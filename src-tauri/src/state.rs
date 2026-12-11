//! Shared application state and the operations on projects that need it.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, RwLock};
use std::time::{Duration, Instant};

use gitcore::discover::{make_project, not_found_reason, repo_id};
use gitcore::{
    ApiError, CancelToken, CloneResult, CloneTarget, Git, GitError, InitInfo, Project, RepoInfo,
    Workspace, ERR_NO_REPOSITORY,
};

use crate::logsession::LogSessions;
use crate::watcher::WatcherHandle;
use crate::workspace;

/// Locks a std mutex, ignoring poisoning (the data is plain state, a panic elsewhere must not
/// take every later command down).
pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn api_error(message: impl Into<String>) -> ApiError {
    ApiError {
        message: message.into(),
        detail: None,
        code: None,
    }
}

/// How long a cancel for a clone that has not started yet is remembered.
const EARLY_CANCEL_TTL: Duration = Duration::from_secs(60);
/// At most this many such cancels are remembered (the oldest go first).
const EARLY_CANCEL_MAX: usize = 64;

fn repo_map(ws: &Workspace) -> HashMap<String, RepoInfo> {
    workspace::all_repos(ws)
        .into_iter()
        .map(|r| (r.id.clone(), r))
        .collect()
}

pub struct AppState {
    pub git: Arc<Git>,
    pub workspace: Mutex<Workspace>,
    pub workspace_path: PathBuf,
    /// Every repo of every project, by repo id. Rebuilt whenever the projects change.
    pub repos: RwLock<HashMap<String, RepoInfo>>,
    pub sessions: Mutex<LogSessions>,
    /// Serializes write commands per repo.
    pub repo_locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    pub watcher: Mutex<WatcherHandle>,
    /// Running clones by operation id, to cancel them.
    pub clones: Mutex<HashMap<String, CancelToken>>,
    /// Operation ids cancelled before their clone started (the UI sends the cancel and the clone
    /// command through separate calls, so the cancel can win), with the time of the cancel.
    early_cancels: Mutex<HashMap<String, Instant>>,
}

impl AppState {
    /// Loads the workspace from `workspace_path` and fills the repo map. The file watcher starts
    /// with `sync_watcher`, which may be slow on big trees, so the caller decides where to run it.
    pub fn new(git: Git, workspace_path: PathBuf, watcher: WatcherHandle) -> Self {
        let ws = workspace::load(&workspace_path);
        let repos = repo_map(&ws);
        AppState {
            git: Arc::new(git),
            workspace: Mutex::new(ws),
            workspace_path,
            repos: RwLock::new(repos),
            sessions: Mutex::new(LogSessions::default()),
            repo_locks: Mutex::new(HashMap::new()),
            watcher: Mutex::new(watcher),
            clones: Mutex::new(HashMap::new()),
            early_cancels: Mutex::new(HashMap::new()),
        }
    }

    pub fn repo(&self, id: &str) -> Result<RepoInfo, ApiError> {
        self.repos
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(id)
            .cloned()
            .ok_or_else(|| api_error("unknown repository"))
    }

    pub fn repo_lock(&self, id: &str) -> Arc<tokio::sync::Mutex<()>> {
        lock(&self.repo_locks)
            .entry(id.to_string())
            .or_default()
            .clone()
    }

    /// Makes the file watcher follow the repos of the workspace. Touches the file system, so call
    /// it from a blocking context.
    pub fn sync_watcher(&self) {
        let repos = workspace::all_repos(&lock(&self.workspace));
        lock(&self.watcher).sync(&repos);
    }

    /// Rebuilds the repo map from the workspace (and prunes the repo locks) and re-syncs the file
    /// watcher.
    pub fn refresh_repos(&self) {
        let map = repo_map(&lock(&self.workspace));
        // Locks of repos that are gone are dropped, unless a command still holds one.
        lock(&self.repo_locks).retain(|id, l| map.contains_key(id) || Arc::strong_count(l) > 1);
        *self.repos.write().unwrap_or_else(|e| e.into_inner()) = map;
        self.sync_watcher();
    }

    fn persist(&self, ws: &Workspace) -> Result<(), ApiError> {
        workspace::save(&self.workspace_path, ws)
            .map_err(|e| api_error(format!("Could not save the workspace: {e}")))
    }

    pub fn workspace_snapshot(&self) -> Workspace {
        lock(&self.workspace).clone()
    }

    pub fn save_ui(&self, ui: serde_json::Value) -> Result<(), ApiError> {
        let mut ws = lock(&self.workspace);
        ws.ui = ui;
        self.persist(&ws)
    }

    /// Adds the folder at `path` as a project (blocking: scans the folder).
    pub fn add_project(&self, path: &str) -> Result<Project, ApiError> {
        let canon = gitcore::paths::canonicalize(Path::new(path))
            .map_err(|e| api_error(format!("Cannot open {path}: {e}")))?;
        if !canon.is_dir() {
            return Err(api_error(format!("{path} is not a folder")));
        }
        let canon_str = canon.to_string_lossy();
        let existing = lock(&self.workspace)
            .projects
            .iter()
            .find(|p| p.path == canon_str)
            .map(|p| p.id.clone());
        let project = make_project(&canon);
        if project.repos.is_empty() {
            // Nothing is saved or applied here, so the saved project keeps what the frontend shows;
            // the init flow (`project_init`, which comes back here) is what changes it.
            // A repository deeper than the scan looks: `git init` here would wrap it, so no offer.
            if let Some(deep) = gitcore::init::deep_repository_error(&canon) {
                return Err(deep.into());
            }
            // The UI offers `git init` for this one (`project_init`), so it tells it by the code.
            return Err(ApiError {
                code: Some(ERR_NO_REPOSITORY.to_string()),
                ..api_error(format!("No Git repository found in {path}"))
            });
        }
        // A folder that is a project already takes the fresh scan (its repos may have changed since: a
        // `.git` removed, or made by `git init` just now), so the saved list is never returned stale.
        if let Some(id) = &existing {
            return self.apply_scan(id, project);
        }
        let (added, saved) = {
            let mut ws = lock(&self.workspace);
            let added = workspace::add_project(&mut ws, project);
            (added, self.persist(&ws))
        };
        self.refresh_repos();
        saved.map(|()| added)
    }

    /// The workspace as the app opens it. Only the active project is checked: the repos whose `.git` was
    /// removed while DeepGit was closed leave it (`prune_project`), and the repos made in its folder since
    /// join it (`adopt_new_repos`, a scan of its folder; a project left with no repo gets the full scan). The
    /// other projects are checked when they are opened, so the start does not scan every project folder
    /// (a slow share would hold it). Blocking.
    pub fn open_workspace(&self) -> Workspace {
        if let Some(id) = self.workspace_snapshot().active_project_id {
            self.prune_project(&id);
            self.adopt_new_repos(&id);
        }
        self.workspace_snapshot()
    }

    /// Drops the stale repos (`workspace::prune_stale_repos`) of project `id` and saves. The folder
    /// checks run on a copy, outside the workspace lock, and the result is applied only when the
    /// project's repos are still what was checked. Returns true when repos were dropped.
    fn prune_project(&self, id: &str) -> bool {
        let Some(seen) = lock(&self.workspace)
            .projects
            .iter()
            .find(|p| p.id == id)
            .cloned()
        else {
            return false;
        };
        let mut checked = seen.clone();
        if !workspace::prune_stale_repos(&mut checked) {
            return false;
        }
        {
            let mut ws = lock(&self.workspace);
            let Some(p) = ws.projects.iter_mut().find(|p| p.id == id) else {
                return false;
            };
            if p.repos != seen.repos {
                return false; // changed meanwhile (a rescan): the next open checks again
            }
            p.repos = checked.repos;
            if let Err(e) = self.persist(&ws) {
                tracing::warn!("cannot save the pruned workspace: {}", e.message);
            }
        }
        self.refresh_repos();
        true
    }

    /// Scans the folder of project `id` and adds the repos that are not in its list yet (a clone or a
    /// `git init` made outside DeepGit). The repos it has stay as they are: removal is the careful job
    /// of `prune_project`, so an unmounted drive or an unreadable folder does not drop them. A project
    /// with no repo left gets the full scan this way. The scan runs outside the workspace lock. Best
    /// effort: a missing folder finds nothing. Returns true when repos were added.
    fn adopt_new_repos(&self, id: &str) -> bool {
        let Some(seen) = lock(&self.workspace)
            .projects
            .iter()
            .find(|p| p.id == id)
            .cloned()
        else {
            return false;
        };
        let path = PathBuf::from(&seen.path);
        if !path.is_dir() {
            return false;
        }
        let fresh = make_project(&path);
        // A listed repo is also known by the id of its canonical path today: the scan names it that way when
        // the path it was saved under now leads there another way (a folder moved behind a symlink, a case
        // change on a case-insensitive drive), and it must not show twice.
        let canonical: HashSet<String> = seen
            .repos
            .iter()
            .filter_map(|r| gitcore::paths::canonicalize(Path::new(&r.path)).ok())
            .map(|c| repo_id(&c))
            .collect();
        {
            let mut ws = lock(&self.workspace);
            let Some(p) = ws.projects.iter_mut().find(|p| p.id == id) else {
                return false;
            };
            let listed: HashSet<&str> = p.repos.iter().map(|r| r.id.as_str()).collect();
            let new: Vec<_> = fresh
                .repos
                .into_iter()
                .filter(|r| !listed.contains(r.id.as_str()) && !canonical.contains(&r.id))
                .collect();
            if new.is_empty() {
                return false;
            }
            p.repos.extend(new);
            if let Err(e) = self.persist(&ws) {
                tracing::warn!(
                    "cannot save the workspace with the new repos: {}",
                    e.message
                );
            }
        }
        self.refresh_repos();
        true
    }

    /// What the "Initialize a Git repository?" dialog shows for the folder at `path`.
    pub fn init_info(&self, path: &str) -> Result<InitInfo, ApiError> {
        let dir = self.folder(path)?;
        Ok(gitcore::init::init_info(&self.git, &dir)?)
    }

    /// Runs `git init` with `branch` in the folder at `path`, then adds the folder as a project (see
    /// `add_project`). A folder that holds a repository, is a bare repository or holds one deeper is
    /// refused, and so is a bad branch: nothing is created (`gitcore::init::init_repository`).
    pub fn init_project(&self, path: &str, branch: &str) -> Result<Project, ApiError> {
        let dir = self.folder(path)?;
        gitcore::init::init_repository(&self.git, &dir, branch)?;
        self.add_project(&dir.to_string_lossy())
    }

    /// The canonical path of the existing folder `path`.
    fn folder(&self, path: &str) -> Result<PathBuf, ApiError> {
        let canon = gitcore::paths::canonicalize(Path::new(path))
            .map_err(|e| api_error(format!("Cannot open {path}: {e}")))?;
        if !canon.is_dir() {
            return Err(api_error(format!("{path} is not a folder")));
        }
        Ok(canon)
    }

    pub fn remove_project(&self, id: &str) -> Result<(), ApiError> {
        let saved = {
            let mut ws = lock(&self.workspace);
            if !workspace::remove_project(&mut ws, id) {
                return Err(api_error("unknown project"));
            }
            self.persist(&ws)
        };
        self.refresh_repos();
        saved
    }

    /// Looks for the repos of project `id` again: repos that are gone leave the project, repos that
    /// appeared (a folder where `git init` ran) join it. A project folder that is missing is an error
    /// and the project stays as it is (the drive may be unmounted). A folder with no repository left
    /// is not an error: the project stays with no repos and the UI offers `git init`.
    pub fn rescan_project(&self, id: &str) -> Result<Project, ApiError> {
        let path = lock(&self.workspace)
            .projects
            .iter()
            .find(|p| p.id == id)
            .map(|p| PathBuf::from(&p.path))
            .ok_or_else(|| api_error("unknown project"))?;
        if !path.is_dir() {
            return Err(api_error(format!(
                "The folder {} no longer exists. Restore it, or remove the project from the list.",
                path.display()
            )));
        }
        self.apply_scan(id, make_project(&path))
    }

    /// Makes `fresh` (a scan of the folder of project `id`) the repo list of the project, and saves.
    fn apply_scan(&self, id: &str, fresh: Project) -> Result<Project, ApiError> {
        let (updated, saved) = {
            let mut ws = lock(&self.workspace);
            let updated = workspace::replace_repos(&mut ws, id, fresh)
                .ok_or_else(|| api_error("unknown project"))?;
            (updated, self.persist(&ws))
        };
        self.refresh_repos();
        saved.map(|()| updated)
    }

    /// Registers a clone and returns its cancel token. An id that is running already is refused. An
    /// id that was cancelled before it got here (see `cancel_clone`) ends at once with the
    /// "cancelled" error.
    pub fn begin_clone(&self, operation_id: &str) -> Result<CancelToken, ApiError> {
        self.begin_clone_at(operation_id, Instant::now())
    }

    fn begin_clone_at(&self, operation_id: &str, now: Instant) -> Result<CancelToken, ApiError> {
        if take_early_cancel(&mut lock(&self.early_cancels), operation_id, now) {
            return Err(GitError::Cancelled.into());
        }
        let mut clones = lock(&self.clones);
        if clones.contains_key(operation_id) {
            return Err(api_error("This clone is already running."));
        }
        let token = CancelToken::new();
        clones.insert(operation_id.to_string(), token.clone());
        Ok(token)
    }

    /// Asks a clone to stop. A running one is stopped; an id that is not running yet is
    /// remembered for a minute so `begin_clone` can refuse it. Ids of finished clones are
    /// remembered too, which is harmless: operation ids are never reused.
    pub fn cancel_clone(&self, operation_id: &str) {
        self.cancel_clone_at(operation_id, Instant::now());
    }

    fn cancel_clone_at(&self, operation_id: &str, now: Instant) {
        if let Some(token) = lock(&self.clones).get(operation_id) {
            token.cancel();
            return;
        }
        let mut early = lock(&self.early_cancels);
        early.retain(|_, at| now.saturating_duration_since(*at) < EARLY_CANCEL_TTL);
        if early.len() >= EARLY_CANCEL_MAX {
            if let Some(oldest) = early
                .iter()
                .min_by_key(|(_, at)| **at)
                .map(|(k, _)| k.clone())
            {
                early.remove(&oldest);
            }
        }
        early.insert(operation_id.to_string(), now);
    }

    pub fn end_clone(&self, operation_id: &str) {
        lock(&self.clones).remove(operation_id);
    }

    /// Fails before the clone starts when `target` is a project that a rescan could not find the
    /// clone in: `clone_path` (the folder the clone will make) is outside the project folder, or a
    /// scan skips it (too deep, or below a folder such as `node_modules` or `.hidden`).
    pub fn check_clone_target(
        &self,
        clone_path: &Path,
        target: &CloneTarget,
    ) -> Result<(), ApiError> {
        let CloneTarget::Project { project_id } = target else {
            return Ok(());
        };
        let ws = lock(&self.workspace);
        let project = ws
            .projects
            .iter()
            .find(|p| &p.id == project_id)
            .ok_or_else(|| api_error("unknown project"))?;
        if !clone_path.starts_with(&project.path) {
            return Err(api_error(format!(
                "The parent folder is outside the project folder {}. Choose a folder inside it, or add the clone to a new project.",
                project.path
            )));
        }
        match not_found_reason(Path::new(&project.path), clone_path) {
            Some(reason) => Err(api_error(reason)),
            None => Ok(()),
        }
    }

    /// Adds the cloned repository at `path` to the project: a rescan of the chosen project, or a
    /// new project whose folder is the clone (blocking: scans the folder).
    pub fn add_cloned(&self, path: &Path, target: &CloneTarget) -> Result<CloneResult, ApiError> {
        let path_str = path.to_string_lossy().into_owned();
        let (project, created_project) = match target {
            CloneTarget::Project { project_id } => (self.rescan_project(project_id)?, false),
            CloneTarget::NewProject => {
                let known = lock(&self.workspace)
                    .projects
                    .iter()
                    .any(|p| Path::new(&p.path) == path);
                (self.add_project(&path_str)?, !known)
            }
        };
        // `check_clone_target` should have made this impossible; if the scan still misses the
        // clone, say where it is instead of claiming it was added.
        let id = repo_id(path);
        if !project.repos.iter().any(|r| r.id == id) {
            return Err(api_error(format!(
                "The repository was cloned to {path_str}, but DeepGit did not find it when it scanned the project {}, so it was not added. Add that folder as a project to open it.",
                project.name
            )));
        }
        Ok(CloneResult {
            path: path_str,
            project,
            created_project,
        })
    }

    /// Makes project `id` the active one and returns it as it is now: repos that stopped being
    /// repositories are dropped, and the repos made in its folder since it was last open join it
    /// (`adopt_new_repos`). The id is saved first, quickly; the folder checks come after, outside the
    /// workspace lock. Only this project is checked. Blocking.
    pub fn set_active_project(&self, id: &str) -> Result<Project, ApiError> {
        let saved = {
            let mut ws = lock(&self.workspace);
            if !workspace::set_active(&mut ws, id) {
                return Err(api_error("unknown project"));
            }
            self.persist(&ws)
        };
        self.prune_project(id);
        self.adopt_new_repos(id);
        let project = lock(&self.workspace)
            .projects
            .iter()
            .find(|p| p.id == id)
            .cloned()
            .ok_or_else(|| api_error("unknown project"))?;
        saved.map(|()| project)
    }

    /// Renames a project (see `workspace::rename_project`) and saves the workspace. When the save
    /// fails, the old name comes back, so the app never shows a name the file does not have.
    pub fn rename_project(&self, id: &str, name: &str) -> Result<Project, ApiError> {
        let mut ws = lock(&self.workspace);
        let old = ws
            .projects
            .iter()
            .find(|p| p.id == id)
            .map(|p| p.name.clone());
        let updated = workspace::rename_project(&mut ws, id, name).map_err(api_error)?;
        if let Err(e) = self.persist(&ws) {
            if let (Some(p), Some(old)) = (ws.projects.iter_mut().find(|p| p.id == id), old) {
                p.name = old;
            }
            return Err(e);
        }
        Ok(updated)
    }
}

/// Checks that `path` is a folder the user opened in DeepGit: the folder of a project, one of its
/// repositories, or a folder inside a project. The app opens nothing else in the file manager, so
/// a path from the webview cannot open an arbitrary location. Returns the path as given (not the
/// canonical one: on Windows that has the `\\?\` prefix, which Explorer does not take).
pub fn folder_in_workspace(ws: &Workspace, path: &str) -> Result<PathBuf, ApiError> {
    let given = PathBuf::from(path);
    let real = given
        .canonicalize()
        .map_err(|e| api_error(format!("The folder {path} is not available: {e}")))?;
    if !real.is_dir() {
        return Err(api_error(format!("{path} is not a folder")));
    }
    let roots = ws
        .projects
        .iter()
        .flat_map(|p| {
            std::iter::once(p.path.as_str()).chain(p.repos.iter().map(|r| r.path.as_str()))
        })
        .filter_map(|root| Path::new(root).canonicalize().ok());
    for root in roots {
        if real.starts_with(&root) {
            return Ok(given);
        }
    }
    Err(api_error(format!(
        "{path} is not a folder of an open project"
    )))
}

/// Removes and reports a remembered early cancel of `id` (stale ones do not count).
fn take_early_cancel(early: &mut HashMap<String, Instant>, id: &str, now: Instant) -> bool {
    early
        .remove(id)
        .is_some_and(|at| now.saturating_duration_since(at) < EARLY_CANCEL_TTL)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn state(dir: &Path) -> AppState {
        let watcher = WatcherHandle::new(Arc::new(|_| {}));
        AppState::new(
            Git::new(None),
            dir.join("cfg").join("workspace.json"),
            watcher,
        )
    }

    fn init_repo(path: &Path) {
        std::fs::create_dir_all(path).unwrap();
        let ok = Command::new("git")
            .args(["init", "-q"])
            .arg(path)
            .status()
            .unwrap()
            .success();
        assert!(ok);
        // a working file: a folder that only held `.git` is empty once the `.git` is gone, and an
        // empty folder is never pruned (it may be an unmounted mount point)
        std::fs::write(path.join("README.md"), "x").unwrap();
    }

    #[test]
    fn clones_register_cancel_and_end() {
        let dir = tempfile::tempdir().unwrap();
        let st = state(dir.path());
        let token = st.begin_clone("op1").unwrap();
        assert!(st.begin_clone("op1").is_err(), "the same id twice");
        assert!(!token.is_cancelled());
        st.cancel_clone("op1");
        assert!(token.is_cancelled());
        st.cancel_clone("unknown"); // nothing happens
        st.end_clone("op1");
        assert!(st.begin_clone("op1").is_ok(), "the id is free again");
    }

    #[test]
    fn removing_a_project_prunes_the_locks_of_its_repos() {
        let dir = tempfile::tempdir().unwrap();
        let st = state(dir.path());
        let root = gitcore::paths::canonicalize(dir.path())
            .unwrap()
            .join("work");
        init_repo(&root.join("first"));
        let project = st.add_project(root.to_str().unwrap()).unwrap();
        let (gone, held) = (&project.repos[0].id, "other");
        st.repo_lock(gone);
        st.repo_lock(held); // not a known repo, but a command holds it
        let guard = st.repo_lock(held);
        st.remove_project(&project.id).unwrap();
        let locks = lock(&st.repo_locks);
        assert!(!locks.contains_key(gone), "the lock of a removed repo goes");
        assert!(locks.contains_key(held), "a lock in use stays");
        drop(guard);
    }

    #[test]
    fn a_cloned_repo_joins_the_project_or_becomes_a_new_one() {
        let dir = tempfile::tempdir().unwrap();
        let st = state(dir.path());
        let root = gitcore::paths::canonicalize(dir.path())
            .unwrap()
            .join("work");
        init_repo(&root.join("first"));
        let project = st.add_project(root.to_str().unwrap()).unwrap();
        let join = CloneTarget::Project {
            project_id: project.id.clone(),
        };

        // a clone folder inside the project folder is fine, one outside is refused before the clone
        assert!(st.check_clone_target(&root.join("sub/new"), &join).is_ok());
        assert!(st.check_clone_target(&root.join("new"), &join).is_ok());
        let outside = gitcore::paths::canonicalize(dir.path())
            .unwrap()
            .join("new");
        let err = st.check_clone_target(&outside, &join).unwrap_err();
        assert!(
            err.message.contains("outside the project folder"),
            "{}",
            err.message
        );
        let unknown = CloneTarget::Project {
            project_id: "nope".into(),
        };
        assert!(st.check_clone_target(&root.join("new"), &unknown).is_err());
        assert!(st
            .check_clone_target(&outside, &CloneTarget::NewProject)
            .is_ok());

        // the clone lands in the project folder: a rescan finds it
        init_repo(&root.join("cloned"));
        let r = st.add_cloned(&root.join("cloned"), &join).unwrap();
        assert!(!r.created_project);
        assert_eq!(r.project.id, project.id);
        assert_eq!(r.project.repos.len(), 2);
        assert!(r.project.repos.iter().any(|x| x.path.ends_with("cloned")));
        assert!(st.repo(&r.project.repos[1].id).is_ok());

        // or it becomes a project of its own
        let alone = gitcore::paths::canonicalize(dir.path())
            .unwrap()
            .join("alone");
        init_repo(&alone);
        let r = st.add_cloned(&alone, &CloneTarget::NewProject).unwrap();
        assert!(r.created_project);
        assert_eq!(r.project.path, alone.to_string_lossy());
        assert_eq!(st.workspace_snapshot().projects.len(), 2);
        // the same folder again is not a new project
        let again = st.add_cloned(&alone, &CloneTarget::NewProject).unwrap();
        assert!(!again.created_project);
        assert_eq!(st.workspace_snapshot().projects.len(), 2);
    }

    #[test]
    fn a_clone_the_scan_would_skip_is_refused_before_it_starts() {
        let dir = tempfile::tempdir().unwrap();
        let st = state(dir.path());
        let root = gitcore::paths::canonicalize(dir.path())
            .unwrap()
            .join("work");
        init_repo(&root.join("first"));
        let project = st.add_project(root.to_str().unwrap()).unwrap();
        let join = CloneTarget::Project {
            project_id: project.id.clone(),
        };
        let refused = |rel: &str| {
            st.check_clone_target(&root.join(rel), &join)
                .unwrap_err()
                .message
        };

        // too deep: level 5 (the project folder is level 0)
        assert!(st.check_clone_target(&root.join("a/b/c/d"), &join).is_ok());
        let msg = refused("a/b/c/d/e");
        assert!(msg.contains("4 levels deep"), "{msg}");
        // below a folder a scan skips
        for skipped in [
            "node_modules",
            "target",
            "dist",
            "build",
            ".venv",
            ".hidden",
        ] {
            let msg = refused(&format!("{skipped}/repo"));
            assert!(msg.contains(&format!("\"{skipped}\"")), "{msg}");
        }
        // and a clone folder that itself starts with a dot
        assert!(refused(".dotrepo").contains("\".dotrepo\""));
        // the same paths are fine for a new project
        assert!(st
            .check_clone_target(&root.join("a/b/c/d/e"), &CloneTarget::NewProject)
            .is_ok());
    }

    #[test]
    fn a_clone_that_a_rescan_misses_is_an_error_that_says_where_it_is() {
        let dir = tempfile::tempdir().unwrap();
        let st = state(dir.path());
        let root = gitcore::paths::canonicalize(dir.path())
            .unwrap()
            .join("work");
        init_repo(&root.join("first"));
        let project = st.add_project(root.to_str().unwrap()).unwrap();
        let join = CloneTarget::Project {
            project_id: project.id.clone(),
        };
        // the check before the clone was skipped on purpose: the repo is in a skipped folder
        let hidden = root.join("node_modules/cloned");
        init_repo(&hidden);
        let err = st.add_cloned(&hidden, &join).unwrap_err();
        assert!(
            err.message.contains(&hidden.to_string_lossy().to_string()),
            "{}",
            err.message
        );
        assert!(err.message.contains("was not added"), "{}", err.message);
    }

    #[test]
    fn a_cancel_before_the_clone_registers_is_remembered_for_a_short_time() {
        let dir = tempfile::tempdir().unwrap();
        let st = state(dir.path());
        let t0 = Instant::now();
        st.cancel_clone_at("early", t0);
        let err = st.begin_clone_at("early", t0).unwrap_err();
        assert_eq!(err.message, "The operation was cancelled.");
        // the memory is used up: the id can run now
        assert!(st.begin_clone_at("early", t0).is_ok());
        st.end_clone("early");

        // a cancel that is older than the time limit does not count
        st.cancel_clone_at("stale", t0);
        let later = t0 + EARLY_CANCEL_TTL + Duration::from_secs(1);
        assert!(st.begin_clone_at("stale", later).is_ok());

        // other ids are not touched
        st.cancel_clone_at("a", t0);
        assert!(st.begin_clone_at("b", t0).is_ok());

        // a cancel of a running clone cancels it and is not remembered
        let token = st.begin_clone_at("run", t0).unwrap();
        st.cancel_clone_at("run", t0);
        assert!(token.is_cancelled());
        st.end_clone("run");
        assert!(st.begin_clone_at("run", t0).is_ok());
    }

    #[test]
    fn remembered_cancels_are_bounded() {
        let dir = tempfile::tempdir().unwrap();
        let st = state(dir.path());
        let t0 = Instant::now();
        for i in 0..(EARLY_CANCEL_MAX + 10) {
            st.cancel_clone_at(&format!("id{i}"), t0 + Duration::from_millis(i as u64));
        }
        assert_eq!(lock(&st.early_cancels).len(), EARLY_CANCEL_MAX);
        // the oldest went first, the newest is still there
        assert!(lock(&st.early_cancels).contains_key(&format!("id{}", EARLY_CANCEL_MAX + 9)));
        assert!(!lock(&st.early_cancels).contains_key("id0"));
        // expired entries are dropped when the next cancel comes
        let later = t0 + EARLY_CANCEL_TTL + Duration::from_secs(5);
        st.cancel_clone_at("fresh", later);
        assert_eq!(lock(&st.early_cancels).len(), 1);
    }

    #[test]
    fn add_project_flow() {
        let dir = tempfile::tempdir().unwrap();
        let st = state(dir.path());

        // folder without repos
        let empty = dir.path().join("empty");
        std::fs::create_dir_all(&empty).unwrap();
        let err = st.add_project(empty.to_str().unwrap()).unwrap_err();
        assert!(
            err.message.starts_with("No Git repository found in "),
            "{}",
            err.message
        );
        // the UI tells this error by its code, not by its text
        assert_eq!(err.code.as_deref(), Some(ERR_NO_REPOSITORY));
        // other failures have no code
        let err = st
            .add_project(dir.path().join("nope").to_str().unwrap())
            .unwrap_err();
        assert_eq!(err.code, None);

        // missing folder
        assert!(st
            .add_project(dir.path().join("nope").to_str().unwrap())
            .is_err());

        // a project with two repos; the first project becomes active
        let proj = dir.path().join("proj");
        init_repo(&proj);
        init_repo(&proj.join("sub"));
        let added = st.add_project(proj.to_str().unwrap()).unwrap();
        assert_eq!(added.repos.len(), 2);
        assert_eq!(
            st.workspace_snapshot().active_project_id.as_deref(),
            Some(added.id.as_str())
        );
        assert!(st.repo(&added.repos[0].id).is_ok());
        assert_eq!(st.repo("zzz").unwrap_err().message, "unknown repository");

        // same path again (even through a trailing slash) returns the existing project
        let again = st.add_project(&format!("{}/", proj.display())).unwrap();
        assert_eq!(again.id, added.id);
        assert_eq!(st.workspace_snapshot().projects.len(), 1);

        // persisted: a new state over the same file sees the project and its repos
        let st2 = state(dir.path());
        assert_eq!(st2.workspace_snapshot().projects.len(), 1);
        assert!(st2.repo(&added.repos[1].id).is_ok());

        // rescan picks up a new repo
        init_repo(&proj.join("other"));
        let rescanned = st.rescan_project(&added.id).unwrap();
        assert_eq!(rescanned.repos.len(), 3);
        assert!(st.repo(&rescanned.repos[2].id).is_ok());

        // removal clears the repo map
        st.remove_project(&added.id).unwrap();
        assert!(st.repo(&added.repos[0].id).is_err());
        assert!(st.remove_project(&added.id).is_err());
    }

    #[test]
    fn a_folder_without_a_repository_can_be_initialized_and_added() {
        let dir = tempfile::tempdir().unwrap();
        let st = state(dir.path());
        let folder = dir.path().join("IRIS-docs");
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.to_str().unwrap();

        let info = st.init_info(path).unwrap();
        assert_eq!(info.name, "IRIS-docs");
        assert!(!info.default_branch.is_empty());
        assert_eq!(info.parent_repo, None);

        // a bad branch fails and creates nothing
        let err = st.init_project(path, "a b").unwrap_err();
        assert_eq!(err.message, "This is not a valid branch name.");
        assert!(!folder.join(".git").exists());
        assert!(st.workspace_snapshot().projects.is_empty());

        // the project is added and active, with one repo on the branch
        let project = st.init_project(path, "trunk").unwrap();
        assert_eq!(project.name, "IRIS-docs");
        assert_eq!(project.repos.len(), 1);
        assert!(folder.join(".git").is_dir());
        let head = Command::new("git")
            .arg("-C")
            .arg(&folder)
            .args(["symbolic-ref", "--short", "HEAD"])
            .output()
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&head.stdout).trim(), "trunk");
        assert_eq!(
            st.workspace_snapshot().active_project_id.as_deref(),
            Some(project.id.as_str())
        );
        assert!(st.repo(&project.repos[0].id).is_ok());

        // a folder that has a repository is not initialized again
        let err = st.init_project(path, "main").unwrap_err();
        assert!(err.message.contains("already"), "{}", err.message);
        // a missing folder is an error without a code
        assert!(st
            .init_info(dir.path().join("nope").to_str().unwrap())
            .is_err());
    }

    #[test]
    fn a_folder_with_only_a_deep_or_bare_repository_is_refused_without_an_init_offer() {
        let dir = tempfile::tempdir().unwrap();
        let st = state(dir.path());

        // a repository 5 levels down: deeper than the scan looks
        let deep = dir.path().join("deep");
        init_repo(&deep.join("a/b/c/d/e"));
        let err = st.add_project(deep.to_str().unwrap()).unwrap_err();
        assert_eq!(err.code.as_deref(), Some(gitcore::ERR_DEEP_REPOSITORY));
        assert_eq!(
            err.message,
            "This folder has Git repositories deeper than DeepGit looks (5 levels). Add the folder that holds them."
        );
        // no dialog and no `git init` for it either
        assert_eq!(
            st.init_info(deep.to_str().unwrap())
                .unwrap_err()
                .code
                .as_deref(),
            Some(gitcore::ERR_DEEP_REPOSITORY)
        );
        assert_eq!(
            st.init_project(deep.to_str().unwrap(), "main")
                .unwrap_err()
                .code
                .as_deref(),
            Some(gitcore::ERR_DEEP_REPOSITORY)
        );
        assert!(!deep.join(".git").exists());
        assert!(st.workspace_snapshot().projects.is_empty());

        // a bare repository: `add_project` says "no repository", the dialog is refused
        let bare = dir.path().join("foo.git");
        std::fs::create_dir_all(&bare).unwrap();
        assert!(Command::new("git")
            .args(["init", "-q", "--bare"])
            .arg(&bare)
            .status()
            .unwrap()
            .success());
        let err = st.add_project(bare.to_str().unwrap()).unwrap_err();
        assert_eq!(err.code.as_deref(), Some(ERR_NO_REPOSITORY));
        let err = st.init_info(bare.to_str().unwrap()).unwrap_err();
        assert_eq!(err.code.as_deref(), Some(gitcore::ERR_BARE_REPOSITORY));
        assert_eq!(
            err.message,
            "This folder is a bare Git repository. DeepGit needs a working folder."
        );
        let err = st.init_project(bare.to_str().unwrap(), "main").unwrap_err();
        assert_eq!(err.code.as_deref(), Some(gitcore::ERR_BARE_REPOSITORY));
        assert!(!bare.join(".git").exists());
    }

    #[test]
    fn a_renamed_project_keeps_its_id_and_name_across_rescans_and_restarts() {
        let dir = tempfile::tempdir().unwrap();
        let st = state(dir.path());
        let proj = dir.path().join("proj");
        init_repo(&proj);
        let added = st.add_project(proj.to_str().unwrap()).unwrap();
        assert_eq!(added.name, "proj");

        let renamed = st.rename_project(&added.id, "  Client A ").unwrap();
        assert_eq!(
            (renamed.id.as_str(), renamed.name.as_str()),
            (added.id.as_str(), "Client A")
        );
        assert_eq!(
            st.rename_project("nope", "x").unwrap_err().message,
            "unknown project"
        );
        assert_eq!(
            st.rename_project(&added.id, "").unwrap_err().message,
            "The project name cannot be empty."
        );

        // a second project cannot take the same name
        let other = dir.path().join("other");
        init_repo(&other);
        let second = st.add_project(other.to_str().unwrap()).unwrap();
        assert_eq!(
            st.rename_project(&second.id, "client a")
                .unwrap_err()
                .message,
            "Another project is already called \"Client A\"."
        );

        // a rescan (and a clone into the project) keeps the name and the id
        init_repo(&proj.join("sub"));
        let rescanned = st.rescan_project(&added.id).unwrap();
        assert_eq!(
            (rescanned.id.as_str(), rescanned.name.as_str()),
            (added.id.as_str(), "Client A")
        );
        assert_eq!(rescanned.repos.len(), 2);
        let ws = st.workspace_snapshot();
        assert_eq!(ws.active_project_id.as_deref(), Some(added.id.as_str()));

        // persisted: a new state over the same file has the name
        let st2 = state(dir.path());
        let back = st2.workspace_snapshot();
        let p = back.projects.iter().find(|p| p.id == added.id).unwrap();
        assert_eq!(p.name, "Client A");
        // adding the same folder again returns the renamed project, not a new one
        assert_eq!(
            st2.add_project(proj.to_str().unwrap()).unwrap().name,
            "Client A"
        );
    }

    /// Removes the `.git` entry of `repo`, like deleting it in a file manager.
    fn remove_git(repo: &Path) {
        std::fs::remove_dir_all(repo.join(".git")).unwrap();
    }

    #[test]
    fn a_project_whose_git_folder_was_deleted_opens_without_the_stale_repo() {
        let dir = tempfile::tempdir().unwrap();
        let st = state(dir.path());
        let proj = dir.path().join("proj");
        init_repo(&proj);
        init_repo(&proj.join("api"));
        let added = st.add_project(proj.to_str().unwrap()).unwrap();
        assert_eq!(added.repos.len(), 2);

        // DeepGit is closed while the nested repo loses its `.git`
        remove_git(&proj.join("api"));
        let st2 = state(dir.path());
        let ws = st2.open_workspace();
        let names: Vec<_> = ws.projects[0]
            .repos
            .iter()
            .map(|r| r.name.as_str())
            .collect();
        assert_eq!(names, vec!["proj"]);
        // the repo map follows, so no command works on the dropped repo any more
        let dropped = added.repos.iter().find(|r| r.name == "api").unwrap();
        assert!(st2.repo(&dropped.id).is_err());
        // and the cleaned workspace was saved
        assert_eq!(
            state(dir.path()).workspace_snapshot().projects[0]
                .repos
                .len(),
            1
        );
    }

    #[test]
    fn a_project_folder_that_lost_its_only_repository_stays_and_offers_init() {
        let dir = tempfile::tempdir().unwrap();
        let st = state(dir.path());
        let proj = dir.path().join("docs");
        init_repo(&proj);
        let added = st.add_project(proj.to_str().unwrap()).unwrap();
        let other = dir.path().join("other");
        init_repo(&other);
        let second = st.add_project(other.to_str().unwrap()).unwrap();

        remove_git(&proj);
        // switching to it: no repo is left, the project itself is not dropped
        let shown = st.set_active_project(&added.id).unwrap();
        assert!(shown.repos.is_empty());
        assert_eq!(shown.id, added.id);
        let ws = st.workspace_snapshot();
        assert_eq!(ws.active_project_id.as_deref(), Some(added.id.as_str()));
        assert_eq!(ws.projects.len(), 2);
        assert!(st.repo(&added.repos[0].id).is_err());

        // adding the folder again goes through the "not a Git repository, initialize?" flow
        let err = st.add_project(proj.to_str().unwrap()).unwrap_err();
        assert_eq!(err.code.as_deref(), Some(ERR_NO_REPOSITORY));
        let info = st.init_info(proj.to_str().unwrap()).unwrap();
        assert_eq!(info.name, "docs");
        let back = st.init_project(proj.to_str().unwrap(), "main").unwrap();
        // the same project (same id and name), with its repo again
        assert_eq!(back.id, added.id);
        assert_eq!(back.repos.len(), 1);
        assert!(st.repo(&back.repos[0].id).is_ok());
        assert_eq!(st.workspace_snapshot().projects.len(), 2);

        // the other project was never touched
        assert_eq!(st.set_active_project(&second.id).unwrap().repos.len(), 1);
    }

    #[test]
    fn adding_a_known_folder_with_no_repository_changes_nothing_that_is_saved() {
        let dir = tempfile::tempdir().unwrap();
        let st = state(dir.path());
        let proj = dir.path().join("docs");
        init_repo(&proj);
        let added = st.add_project(proj.to_str().unwrap()).unwrap();

        remove_git(&proj);
        // the user cancels the init dialog: the backend keeps the project as the frontend still shows it
        let err = st.add_project(proj.to_str().unwrap()).unwrap_err();
        assert_eq!(err.code.as_deref(), Some(ERR_NO_REPOSITORY));
        let kept = st.workspace_snapshot();
        assert_eq!(kept.projects[0].repos, added.repos);
        assert!(st.repo(&added.repos[0].id).is_ok());
        assert_eq!(
            state(dir.path()).workspace_snapshot().projects[0].repos,
            added.repos
        );
    }

    #[test]
    fn opening_the_workspace_checks_only_the_active_project_and_keeps_an_emptied_folder() {
        let dir = tempfile::tempdir().unwrap();
        let st = state(dir.path());
        let a = dir.path().join("a");
        let b = dir.path().join("b");
        init_repo(&a);
        init_repo(&b);
        let pa = st.add_project(a.to_str().unwrap()).unwrap();
        let pb = st.add_project(b.to_str().unwrap()).unwrap();
        assert_eq!(
            st.workspace_snapshot().active_project_id.as_deref(),
            Some(pa.id.as_str())
        );

        // both lose their `.git`, DeepGit is closed
        remove_git(&a);
        remove_git(&b);
        let ws = state(dir.path()).open_workspace();
        let repos_of = |id: &str| ws.projects.iter().find(|p| p.id == id).unwrap().repos.len();
        // the active project was checked; the other one waits until it is opened
        assert_eq!(repos_of(&pa.id), 0);
        assert_eq!(repos_of(&pb.id), 1);

        // opening the other project checks it
        let st2 = state(dir.path());
        assert_eq!(st2.set_active_project(&pb.id).unwrap().repos.len(), 0);

        // a repo folder that is empty (a mount point that is not mounted) is not pruned when it opens
        let c = dir.path().join("c");
        init_repo(&c);
        let pc = st2.add_project(c.to_str().unwrap()).unwrap();
        remove_git(&c);
        std::fs::remove_file(c.join("README.md")).unwrap();
        assert_eq!(st2.set_active_project(&pc.id).unwrap().repos.len(), 1);
    }

    #[test]
    fn a_folder_that_becomes_a_repository_again_is_found_on_rescan_and_on_switch() {
        let dir = tempfile::tempdir().unwrap();
        let st = state(dir.path());
        let proj = dir.path().join("proj");
        init_repo(&proj);
        let added = st.add_project(proj.to_str().unwrap()).unwrap();
        let other = dir.path().join("other");
        init_repo(&other);
        let second = st.add_project(other.to_str().unwrap()).unwrap();

        remove_git(&proj);
        let emptied = st.rescan_project(&added.id).unwrap();
        assert!(emptied.repos.is_empty());
        assert!(st.repo(&added.repos[0].id).is_err());

        // `git init` by hand, outside DeepGit
        init_repo(&proj);
        let back = st.rescan_project(&added.id).unwrap();
        assert_eq!(back.repos.len(), 1);
        assert!(st.repo(&back.repos[0].id).is_ok());

        // the same, found when the user switches to the project
        remove_git(&proj);
        st.rescan_project(&added.id).unwrap();
        st.set_active_project(&second.id).unwrap();
        init_repo(&proj);
        assert_eq!(st.set_active_project(&added.id).unwrap().repos.len(), 1);
    }

    #[test]
    fn a_missing_project_folder_is_reported_and_keeps_the_project() {
        let dir = tempfile::tempdir().unwrap();
        let st = state(dir.path());
        let proj = dir.path().join("gone");
        init_repo(&proj);
        let added = st.add_project(proj.to_str().unwrap()).unwrap();
        std::fs::remove_dir_all(&proj).unwrap();

        let err = st.rescan_project(&added.id).unwrap_err();
        assert!(err.message.contains("no longer exists"), "{}", err.message);
        // an unmounted drive looks the same: the repos stay, and load and switch do not fail
        let ws = state(dir.path()).open_workspace();
        assert_eq!(ws.projects[0].repos.len(), 1);
        assert_eq!(st.set_active_project(&added.id).unwrap().repos.len(), 1);
        assert_eq!(st.workspace_snapshot().projects.len(), 1);
    }

    #[test]
    fn opening_a_project_finds_the_repositories_made_in_it_since() {
        let dir = tempfile::tempdir().unwrap();
        let st = state(dir.path());
        let proj = dir.path().join("proj");
        init_repo(&proj.join("app"));
        let added = st.add_project(proj.to_str().unwrap()).unwrap();
        assert_eq!(added.repos.len(), 1);
        let other = dir.path().join("other");
        init_repo(&other);
        let second = st.add_project(other.to_str().unwrap()).unwrap();
        st.set_active_project(&second.id).unwrap();

        // a clone or `git init` outside DeepGit, while another project is open
        init_repo(&proj.join("lib"));
        let shown = st.set_active_project(&added.id).unwrap();
        let mut names: Vec<_> = shown.repos.iter().map(|r| r.name.as_str()).collect();
        names.sort();
        assert_eq!(names, ["app", "lib"]);
        assert!(shown.repos.iter().all(|r| st.repo(&r.id).is_ok()));
        // the known repo keeps its entry (id and name), and the result is saved
        assert_eq!(shown.repos[0], added.repos[0]);
        assert_eq!(
            state(dir.path()).workspace_snapshot().projects[0]
                .repos
                .len(),
            2
        );

        // the same when DeepGit starts with the project active
        init_repo(&proj.join("tools"));
        let ws = state(dir.path()).open_workspace();
        let p = ws.projects.iter().find(|p| p.id == added.id).unwrap();
        assert_eq!(p.repos.len(), 3);
    }

    #[cfg(unix)]
    #[test]
    fn a_repo_saved_under_a_path_that_now_leads_there_another_way_is_not_listed_twice() {
        let dir = tempfile::tempdir().unwrap();
        let st = state(dir.path());
        let proj = dir.path().join("real").join("proj");
        init_repo(&proj.join("app"));
        let added = st.add_project(proj.to_str().unwrap()).unwrap();
        // saved before the folder moved: the old path is now a symlink to the new place
        std::os::unix::fs::symlink(dir.path().join("real"), dir.path().join("old")).unwrap();
        let old_app = gitcore::paths::canonicalize(dir.path())
            .unwrap()
            .join("old")
            .join("proj")
            .join("app");
        {
            let mut ws = lock(&st.workspace);
            let r = &mut ws.projects[0].repos[0];
            r.path = old_app.to_string_lossy().into_owned();
            r.id = gitcore::discover::path_id(&r.path); // the id it was saved with
        }
        let shown = st.set_active_project(&added.id).unwrap();
        assert_eq!(shown.repos.len(), 1, "{:?}", shown.repos);
    }

    #[test]
    fn only_folders_of_open_projects_open_in_the_file_manager() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("proj");
        let repo = dir.path().join("elsewhere").join("api");
        let inner = root.join("services");
        std::fs::create_dir_all(&inner).unwrap();
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::write(root.join("file.txt"), "x").unwrap();
        let s = |p: &Path| p.to_string_lossy().into_owned();
        let ws = Workspace {
            projects: vec![Project {
                id: "p".into(),
                name: "proj".into(),
                path: s(&root),
                repos: vec![RepoInfo {
                    id: "r".into(),
                    name: "api".into(),
                    path: s(&repo),
                }],
            }],
            ..Default::default()
        };
        // the project folder, a folder inside it and a repository outside it
        assert_eq!(folder_in_workspace(&ws, &s(&root)).unwrap(), root);
        assert_eq!(folder_in_workspace(&ws, &s(&inner)).unwrap(), inner);
        assert_eq!(folder_in_workspace(&ws, &s(&repo)).unwrap(), repo);
        // a folder of no project, `..` out of a project, a file and a missing folder
        assert!(folder_in_workspace(&ws, &s(dir.path())).is_err());
        assert!(folder_in_workspace(&ws, &s(&root.join(".."))).is_err());
        assert!(folder_in_workspace(&ws, &s(&root.join("file.txt"))).is_err());
        assert!(folder_in_workspace(&ws, &s(&root.join("gone"))).is_err());
    }
}
