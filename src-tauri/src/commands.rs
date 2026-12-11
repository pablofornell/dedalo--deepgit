//! `#[tauri::command]` wrappers (PLAN.md section 5). Every command is async; gitcore is blocking,
//! so each call runs in `spawn_blocking`. Write commands hold the per-repo lock and emit
//! `repo-changed` afterwards, whether the call succeeded or not.

use std::sync::Arc;

use gitcore::{
    clone as gitclone, conflicts as gitconflicts, diff, files as gitfiles, history, image, log,
    ops, refs as gitrefs, status, ApiError, CloneOpts, CloneProgress, CloneResult, CloneTarget,
    CommitDetails, CommitRow, ConflictEntry, ConflictSide, ConflictVersions, DiffSpec, FileDiff,
    FileHistory, FileImages, FileList, Git, GrepQuery, GrepResult, HunkRef, IgnoreBlock,
    IgnoreFile, IgnoreTarget, InitInfo, LogQuery, LogSessionInfo, MergeOpts, OpResult, Project,
    Refs, RepoChanged, RepoInfo, RepoSummary, ResetMode, RevTree, StashUntracked, TextFile,
    WorkingTree, Workspace,
};
use gitcore::{AuthMode, GitError};
use tauri::{AppHandle, Emitter, State};

use crate::memory;
use crate::state::{api_error, lock, AppState};

type St<'a> = State<'a, Arc<AppState>>;
type Res<T> = Result<T, ApiError>;

/// Runs a blocking closure off the async runtime.
async fn blocking<T, F>(f: F) -> Res<T>
where
    T: Send + 'static,
    F: FnOnce() -> Res<T> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| api_error(format!("background task failed: {e}")))?
}

/// A read-only gitcore call on one repo.
async fn read<T, F>(state: &AppState, repo_id: &str, f: F) -> Res<T>
where
    T: Send + 'static,
    F: FnOnce(&Git, &RepoInfo) -> Result<T, GitError> + Send + 'static,
{
    let repo = state.repo(repo_id)?;
    let git = state.git.clone();
    blocking(move || f(&git, &repo).map_err(ApiError::from)).await
}

/// A mutating gitcore call: serialized per repo, followed by `repo-changed`.
async fn write<T, F>(app: &AppHandle, state: &AppState, repo_id: &str, f: F) -> Res<T>
where
    T: Send + 'static,
    F: FnOnce(&Git, &RepoInfo) -> Result<T, GitError> + Send + 'static,
{
    let repo = state.repo(repo_id)?;
    let git = state.git.clone();
    let _guard = state.repo_lock(repo_id).lock_owned().await;
    let result = blocking(move || f(&git, &repo).map_err(ApiError::from)).await;
    let _ = app.emit(
        "repo-changed",
        RepoChanged {
            repo_id: repo_id.to_string(),
        },
    );
    result
}

// ------------------------------------------------------------------ workspace

#[tauri::command]
pub async fn workspace_load(state: St<'_>) -> Res<Workspace> {
    let st = state.inner().clone();
    blocking(move || Ok(st.open_workspace())).await
}

#[tauri::command]
pub async fn workspace_save_ui(state: St<'_>, ui: serde_json::Value) -> Res<()> {
    let st = state.inner().clone();
    blocking(move || st.save_ui(ui)).await
}

#[tauri::command]
pub async fn project_add(state: St<'_>, path: String) -> Res<Project> {
    let st = state.inner().clone();
    blocking(move || st.add_project(&path)).await
}

#[tauri::command]
pub async fn project_init_info(state: St<'_>, path: String) -> Res<InitInfo> {
    let st = state.inner().clone();
    blocking(move || st.init_info(&path)).await
}

#[tauri::command]
pub async fn project_init(state: St<'_>, path: String, branch: String) -> Res<Project> {
    let st = state.inner().clone();
    blocking(move || st.init_project(&path, &branch)).await
}

#[tauri::command]
pub async fn project_remove(state: St<'_>, project_id: String) -> Res<()> {
    let st = state.inner().clone();
    blocking(move || st.remove_project(&project_id)).await
}

#[tauri::command]
pub async fn project_rescan(state: St<'_>, project_id: String) -> Res<Project> {
    let st = state.inner().clone();
    blocking(move || st.rescan_project(&project_id)).await
}

#[tauri::command]
pub async fn project_set_active(state: St<'_>, project_id: String) -> Res<Project> {
    let st = state.inner().clone();
    blocking(move || st.set_active_project(&project_id)).await
}

/// Summaries of the given repos, computed in parallel. A repo whose summary fails (for example
/// its folder was deleted) is left out and logged, so one broken repo does not blank the UI.
#[tauri::command]
pub async fn repo_summaries(state: St<'_>, repo_ids: Vec<String>) -> Res<Vec<RepoSummary>> {
    let repos = repo_ids
        .iter()
        .map(|id| state.repo(id))
        .collect::<Res<Vec<_>>>()?;
    let git = state.git.clone();
    blocking(move || {
        // A small pool, not a thread per repo: a workspace can hold hundreds.
        let results = gitcore::log::parallel_map(&repos, |r| {
            Ok(match gitrefs::repo_summary(&git, r) {
                Ok(sum) => Some(sum),
                Err(e) => {
                    tracing::warn!("summary of {} failed: {e}", r.name);
                    None
                }
            })
        });
        Ok(results
            .into_iter()
            .filter_map(|r| r.ok().flatten())
            .collect())
    })
    .await
}

// ------------------------------------------------------------------ log sessions

#[tauri::command]
pub async fn log_open(state: St<'_>, query: LogQuery) -> Res<LogSessionInfo> {
    if query.repo_ids.is_empty() {
        return Err(api_error("no repository selected"));
    }
    let repos = query
        .repo_ids
        .iter()
        .map(|id| state.repo(id))
        .collect::<Res<Vec<_>>>()?;
    let st = state.inner().clone();
    let info = blocking(move || {
        let (rows, max_lanes, truncated, skipped) = log::load(&st.git, &repos, &query)?;
        Ok(lock(&st.sessions).open(rows, max_lanes, truncated, skipped))
    })
    .await;
    // The build buffers are free now, and the open may have evicted older sessions.
    memory::release_free_heap();
    info
}

#[tauri::command]
pub async fn log_rows(
    state: St<'_>,
    session_id: u64,
    start: u32,
    count: u32,
) -> Res<Vec<CommitRow>> {
    let session = lock(&state.sessions)
        .get(session_id)
        .ok_or_else(|| api_error("unknown log session"))?;
    Ok(session.range(start, count))
}

#[tauri::command]
pub async fn log_find(
    state: St<'_>,
    session_id: u64,
    oid: String,
    repo_id: Option<String>,
) -> Res<Option<u32>> {
    let session = lock(&state.sessions)
        .get(session_id)
        .ok_or_else(|| api_error("unknown log session"))?;
    Ok(session.find(&oid, repo_id.as_deref()))
}

#[tauri::command]
pub async fn log_close(state: St<'_>, session_id: u64) -> Res<()> {
    lock(&state.sessions).close(session_id);
    memory::release_free_heap();
    Ok(())
}

// ------------------------------------------------------------------ read

#[tauri::command]
pub async fn refs(state: St<'_>, repo_id: String) -> Res<Refs> {
    read(&state, &repo_id, gitrefs::read_refs).await
}

#[tauri::command]
pub async fn commit_details(state: St<'_>, repo_id: String, oid: String) -> Res<CommitDetails> {
    read(&state, &repo_id, move |g, r| {
        diff::commit_details(g, r, &oid)
    })
    .await
}

#[tauri::command]
pub async fn stash_untracked(
    state: St<'_>,
    repo_id: String,
    oid: String,
) -> Res<Option<StashUntracked>> {
    read(&state, &repo_id, move |g, r| {
        diff::stash_untracked(g, r, &oid)
    })
    .await
}

#[tauri::command]
pub async fn branches_containing(state: St<'_>, repo_id: String, oid: String) -> Res<Vec<String>> {
    read(&state, &repo_id, move |g, r| {
        gitrefs::branches_containing(g, r, &oid)
    })
    .await
}

#[tauri::command]
pub async fn unpushed_count(state: St<'_>, repo_id: String, branch: String) -> Res<u32> {
    read(&state, &repo_id, move |g, r| {
        gitrefs::unpushed_count(g, r, &branch)
    })
    .await
}

#[tauri::command]
pub async fn working_tree(state: St<'_>, repo_id: String) -> Res<WorkingTree> {
    read(&state, &repo_id, status::working_tree).await
}

#[tauri::command]
pub async fn file_diff(
    state: St<'_>,
    repo_id: String,
    spec: DiffSpec,
    path: String,
    old_path: Option<String>,
    context: u32,
) -> Res<FileDiff> {
    read(&state, &repo_id, move |g, r| {
        diff::file_diff(g, r, &spec, &path, old_path.as_deref(), context)
    })
    .await
}

#[tauri::command]
pub async fn file_content(
    state: St<'_>,
    repo_id: String,
    rev: Option<String>,
    path: String,
) -> Res<String> {
    read(&state, &repo_id, move |g, r| {
        diff::file_content(g, r, rev.as_deref(), &path)
    })
    .await
}

/// The two sides of an image file (base64, 20 MiB cap) for the image diff.
#[tauri::command]
pub async fn file_images(
    state: St<'_>,
    repo_id: String,
    spec: DiffSpec,
    path: String,
    old_path: Option<String>,
) -> Res<FileImages> {
    read(&state, &repo_id, move |g, r| {
        image::file_images(g, r, &spec, &path, old_path.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn list_files(state: St<'_>, repo_id: String) -> Res<FileList> {
    read(&state, &repo_id, gitfiles::list_files).await
}

/// The files of a revision (a remote branch for "Remote files"), as a clean clone has them, and
/// how the worktree differs from it.
#[tauri::command]
pub async fn rev_tree(state: St<'_>, repo_id: String, rev: String) -> Res<RevTree> {
    read(&state, &repo_id, move |g, r| {
        gitcore::tree::rev_tree(g, r, &rev)
    })
    .await
}

/// Searches the files of a revision (`git grep` on the commit), like "Search in files": the
/// matching lines grouped by file, at most 5000.
#[tauri::command]
pub async fn rev_grep(
    state: St<'_>,
    repo_id: String,
    rev: String,
    query: GrepQuery,
) -> Res<GrepResult> {
    read(&state, &repo_id, move |g, r| {
        gitcore::tree::rev_grep(g, r, &rev, &query)
    })
    .await
}

/// The commits that touched one file, following renames (`git log --follow`), newest first.
/// `limit` 0 means the default page; ask the next page with `skip` raised by what came back.
#[tauri::command]
pub async fn file_history(
    state: St<'_>,
    repo_id: String,
    path: String,
    skip: u32,
    limit: u32,
) -> Res<FileHistory> {
    read(&state, &repo_id, move |g, r| {
        history::file_history(g, r, &path, skip, limit)
    })
    .await
}

#[tauri::command]
pub async fn read_text_file(state: St<'_>, repo_id: String, path: String) -> Res<TextFile> {
    read(&state, &repo_id, move |g, r| {
        gitfiles::read_text_file(g, r, &path)
    })
    .await
}

#[tauri::command]
pub async fn read_ignore_file(
    state: St<'_>,
    repo_id: String,
    target: IgnoreTarget,
) -> Res<IgnoreFile> {
    read(&state, &repo_id, move |g, r| {
        gitfiles::read_ignore_file(g, r, target)
    })
    .await
}

#[tauri::command]
pub async fn last_commit_message(state: St<'_>, repo_id: String) -> Res<String> {
    read(&state, &repo_id, diff::last_commit_message).await
}

// ------------------------------------------------------------------ write: index and worktree

#[tauri::command]
pub async fn stage(app: AppHandle, state: St<'_>, repo_id: String, paths: Vec<String>) -> Res<()> {
    write(&app, &state, &repo_id, move |g, r| ops::stage(g, r, &paths)).await
}

#[tauri::command]
pub async fn unstage(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    paths: Vec<String>,
) -> Res<()> {
    write(&app, &state, &repo_id, move |g, r| {
        ops::unstage(g, r, &paths)
    })
    .await
}

#[tauri::command]
pub async fn discard(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    paths: Vec<String>,
) -> Res<()> {
    write(&app, &state, &repo_id, move |g, r| {
        ops::discard(g, r, &paths)
    })
    .await
}

/// JS: `{ repoId, path, hunkIndex, reverse, oldPath?, expected?, context? }`. `expected` (the
/// `{ oldStart, oldLines, newStart, newLines, hash? }` of the hunk the user saw; `hash` is the
/// FNV-1a body hash of `gitcore::hunk_hash`) selects the hunk and makes the call fail when the
/// file changed; `context` is the context of the diff shown (3 when
/// absent); `oldPath` is the old path of a staged rename.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn stage_hunk(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    path: String,
    hunk_index: u32,
    reverse: bool,
    old_path: Option<String>,
    expected: Option<HunkRef>,
    context: Option<u32>,
) -> Res<()> {
    write(&app, &state, &repo_id, move |g, r| {
        let opts = ops::HunkOpts {
            old_path: old_path.as_deref(),
            expected,
            context,
        };
        ops::stage_hunk(g, r, &path, hunk_index, reverse, &opts)
    })
    .await
}

/// JS: `{ repoId, path, hunkIndex, expected?, context? }` (see `stage_hunk`).
#[tauri::command]
pub async fn discard_hunk(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    path: String,
    hunk_index: u32,
    expected: Option<HunkRef>,
    context: Option<u32>,
) -> Res<()> {
    write(&app, &state, &repo_id, move |g, r| {
        let opts = ops::HunkOpts {
            old_path: None,
            expected,
            context,
        };
        ops::discard_hunk(g, r, &path, hunk_index, &opts)
    })
    .await
}

#[tauri::command]
pub async fn write_text_file(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    path: String,
    content: String,
    expected_version: Option<String>,
) -> Res<String> {
    write(&app, &state, &repo_id, move |g, r| {
        gitfiles::write_text_file(g, r, &path, &content, expected_version.as_deref())
    })
    .await
}

/// JS: `{ repoId, target: "gitignore" | "exclude" | "global", patterns }`. Returns the lines added.
#[tauri::command]
pub async fn append_ignore_rules(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    target: IgnoreTarget,
    patterns: Vec<String>,
) -> Res<Vec<String>> {
    let added = write(&app, &state, &repo_id, move |g, r| {
        gitfiles::append_ignore_rules(g, r, target, &patterns)
    })
    .await?;
    if target == IgnoreTarget::Global && !added.is_empty() {
        notify_other_repos(&app, &state, &repo_id);
    }
    Ok(added)
}

/// JS: `{ repoId, target, blocks: [{ header, lines }], order: [header] }`. Adds blocks of rules (templates);
/// `order` lists the headers of every template in their canonical order. Returns the headers of the blocks
/// that were added.
#[tauri::command]
pub async fn append_ignore_blocks(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    target: IgnoreTarget,
    blocks: Vec<IgnoreBlock>,
    order: Vec<String>,
) -> Res<Vec<String>> {
    let added = write(&app, &state, &repo_id, move |g, r| {
        gitfiles::append_ignore_blocks(g, r, target, &blocks, &order)
    })
    .await?;
    if target == IgnoreTarget::Global && !added.is_empty() {
        notify_other_repos(&app, &state, &repo_id);
    }
    Ok(added)
}

/// The global ignore file is read by every repository: after a write, each open repo but `repo_id` (the
/// `write` call told that one) gets `repo-changed`, so its file lists drop the files that are ignored now.
fn notify_other_repos(app: &AppHandle, state: &AppState, repo_id: &str) {
    for id in other_repo_ids(&state.workspace_snapshot(), repo_id) {
        let _ = app.emit("repo-changed", RepoChanged { repo_id: id });
    }
}

/// The ids of the repos of every project except `repo_id`, each once (a repo can be in two projects).
fn other_repo_ids(ws: &gitcore::Workspace, repo_id: &str) -> Vec<String> {
    let mut seen = std::collections::BTreeSet::new();
    let mut out = Vec::new();
    for r in ws.projects.iter().flat_map(|p| &p.repos) {
        if r.id != repo_id && seen.insert(r.id.clone()) {
            out.push(r.id.clone());
        }
    }
    out
}

// ------------------------------------------------------------------ write: commits and branches

#[tauri::command]
pub async fn commit(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    message: String,
    amend: bool,
    sign_off: bool,
) -> Res<OpResult> {
    write(&app, &state, &repo_id, move |g, r| {
        ops::commit(g, r, &message, amend, sign_off)
    })
    .await
}

/// Commits only `paths` (`git commit --only`): other staged files stay staged.
#[tauri::command]
pub async fn commit_paths(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    message: String,
    sign_off: bool,
    paths: Vec<String>,
) -> Res<OpResult> {
    write(&app, &state, &repo_id, move |g, r| {
        ops::commit_paths(g, r, &message, sign_off, &paths)
    })
    .await
}

#[tauri::command]
pub async fn checkout(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    target: String,
    new_branch: Option<String>,
) -> Res<OpResult> {
    write(&app, &state, &repo_id, move |g, r| {
        ops::checkout(g, r, &target, new_branch.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn branch_create(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    name: String,
    start_point: String,
    checkout: bool,
) -> Res<OpResult> {
    write(&app, &state, &repo_id, move |g, r| {
        ops::branch_create(g, r, &name, &start_point, checkout)
    })
    .await
}

#[tauri::command]
pub async fn branch_delete(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    name: String,
    force: bool,
    remote: bool,
) -> Res<OpResult> {
    write(&app, &state, &repo_id, move |g, r| {
        ops::branch_delete(g, r, &name, force, remote)
    })
    .await
}

/// JS: `{ repoId, oldName, newName }` (PLAN.md calls them `old` / `new`, which are awkward names).
#[tauri::command]
pub async fn branch_rename(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    old_name: String,
    new_name: String,
) -> Res<OpResult> {
    write(&app, &state, &repo_id, move |g, r| {
        ops::branch_rename(g, r, &old_name, &new_name)
    })
    .await
}

#[tauri::command]
pub async fn merge(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    target: String,
    opts: MergeOpts,
) -> Res<OpResult> {
    write(&app, &state, &repo_id, move |g, r| {
        ops::merge(g, r, &target, &opts)
    })
    .await
}

#[tauri::command]
pub async fn rebase(app: AppHandle, state: St<'_>, repo_id: String, onto: String) -> Res<OpResult> {
    write(&app, &state, &repo_id, move |g, r| ops::rebase(g, r, &onto)).await
}

#[tauri::command]
pub async fn cherry_pick(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    oids: Vec<String>,
) -> Res<OpResult> {
    write(&app, &state, &repo_id, move |g, r| {
        ops::cherry_pick(g, r, &oids)
    })
    .await
}

#[tauri::command]
pub async fn revert(app: AppHandle, state: St<'_>, repo_id: String, oid: String) -> Res<OpResult> {
    write(&app, &state, &repo_id, move |g, r| ops::revert(g, r, &oid)).await
}

#[tauri::command]
pub async fn reset(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    target: String,
    mode: ResetMode,
) -> Res<OpResult> {
    write(&app, &state, &repo_id, move |g, r| {
        ops::reset(g, r, &target, mode)
    })
    .await
}

#[tauri::command]
pub async fn op_continue(app: AppHandle, state: St<'_>, repo_id: String) -> Res<OpResult> {
    write(&app, &state, &repo_id, ops::op_continue).await
}

#[tauri::command]
pub async fn op_abort(app: AppHandle, state: St<'_>, repo_id: String) -> Res<OpResult> {
    write(&app, &state, &repo_id, ops::op_abort).await
}

#[tauri::command]
pub async fn op_skip(app: AppHandle, state: St<'_>, repo_id: String) -> Res<OpResult> {
    write(&app, &state, &repo_id, ops::op_skip).await
}

// ------------------------------------------------------------------ write: remotes

/// `background` marks the auto-fetch: it never opens a login dialog (saved credentials only, it
/// fails fast otherwise). A fetch the user starts leaves it out.
#[tauri::command]
pub async fn fetch(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    remote: Option<String>,
    prune: bool,
    background: Option<bool>,
) -> Res<OpResult> {
    let background = background.unwrap_or(false);
    write(&app, &state, &repo_id, move |g, r| {
        if background {
            let silent = g.clone().with_auth_mode(AuthMode::Silent);
            ops::fetch(&silent, r, remote.as_deref(), prune)
        } else {
            ops::fetch(g, r, remote.as_deref(), prune)
        }
    })
    .await
}

#[tauri::command]
pub async fn pull(app: AppHandle, state: St<'_>, repo_id: String, rebase: bool) -> Res<OpResult> {
    write(&app, &state, &repo_id, move |g, r| ops::pull(g, r, rebase)).await
}

// Mirrors the PLAN.md argument list.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn push(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    remote: Option<String>,
    branch: Option<String>,
    force: bool,
    set_upstream: bool,
    tags: bool,
) -> Res<OpResult> {
    write(&app, &state, &repo_id, move |g, r| {
        ops::push(
            g,
            r,
            remote.as_deref(),
            branch.as_deref(),
            force,
            set_upstream,
            tags,
        )
    })
    .await
}

// ------------------------------------------------------------------ write: stash and tags

/// JS: `{ repoId, message, includeUntracked, keepIndex, paths? }`; with `paths` only those files are stashed.
#[tauri::command]
pub async fn stash_save(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    message: Option<String>,
    include_untracked: bool,
    keep_index: bool,
    paths: Option<Vec<String>>,
) -> Res<OpResult> {
    write(&app, &state, &repo_id, move |g, r| {
        ops::stash_save_paths(
            g,
            r,
            message.as_deref(),
            include_untracked,
            keep_index,
            paths.as_deref().unwrap_or(&[]),
        )
    })
    .await
}

/// JS: `{ repoId, index, oid? }`; with `oid` (the stash commit the UI listed) the call fails when
/// `stash@{index}` is a different commit by now. Same for `stash_pop` and `stash_drop`.
#[tauri::command]
pub async fn stash_apply(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    index: u32,
    oid: Option<String>,
) -> Res<OpResult> {
    write(&app, &state, &repo_id, move |g, r| {
        ops::stash_apply(g, r, index, oid.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn stash_pop(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    index: u32,
    oid: Option<String>,
) -> Res<OpResult> {
    write(&app, &state, &repo_id, move |g, r| {
        ops::stash_pop(g, r, index, oid.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn stash_drop(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    index: u32,
    oid: Option<String>,
) -> Res<OpResult> {
    write(&app, &state, &repo_id, move |g, r| {
        ops::stash_drop(g, r, index, oid.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn tag_create(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    name: String,
    target: String,
    message: Option<String>,
) -> Res<OpResult> {
    write(&app, &state, &repo_id, move |g, r| {
        ops::tag_create(g, r, &name, &target, message.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn tag_delete(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    name: String,
) -> Res<OpResult> {
    write(&app, &state, &repo_id, move |g, r| {
        ops::tag_delete(g, r, &name)
    })
    .await
}

// ------------------------------------------------------------------ clone

/// Payload of the `clone-progress` event.
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct CloneProgressEvent {
    operation_id: String,
    #[serde(flatten)]
    progress: CloneProgress,
}

/// JS: `{ operationId, url, parentDir, dirName, opts, target }`. Clones into `parentDir/dirName`,
/// emits `clone-progress` events tagged with `operationId`, then adds the new repository to the
/// project (`target`). `clone_cancel` with the same id stops it. A failed or cancelled clone
/// leaves nothing behind.
// Mirrors the PLAN.md argument list.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn clone_repo(
    app: AppHandle,
    state: St<'_>,
    operation_id: String,
    url: String,
    parent_dir: String,
    dir_name: String,
    opts: CloneOpts,
    target: CloneTarget,
) -> Res<CloneResult> {
    let cancel = state.begin_clone(&operation_id)?;
    let st = state.inner().clone();
    let id = operation_id.clone();
    let result = blocking(move || {
        let plan =
            gitclone::plan_clone(&url, &parent_dir, &dir_name, &opts).map_err(ApiError::from)?;
        st.check_clone_target(&plan.target, &target)?;
        let sink: gitclone::ProgressSink = Arc::new(move |progress| {
            let _ = app.emit(
                "clone-progress",
                CloneProgressEvent {
                    operation_id: id.clone(),
                    progress,
                },
            );
        });
        let path =
            gitclone::run_clone(&st.git, &plan, &opts, &cancel, sink).map_err(ApiError::from)?;
        st.add_cloned(&path, &target)
    })
    .await;
    state.end_clone(&operation_id);
    result
}

/// Stops the clone with this operation id. Does nothing when it has finished already.
#[tauri::command]
pub async fn clone_cancel(state: St<'_>, operation_id: String) -> Res<()> {
    state.cancel_clone(&operation_id);
    Ok(())
}

// ------------------------------------------------------------------ conflicts

/// Every unmerged file of a repo; `ours` / `theirs` already follow the user's view (rebase swap).
#[tauri::command]
pub async fn conflicts(state: St<'_>, repo_id: String) -> Res<Vec<ConflictEntry>> {
    read(&state, &repo_id, gitconflicts::conflicts).await
}

/// Base, yours and theirs of one conflicted file, with labels, the swap flag and the line ending.
#[tauri::command]
pub async fn conflict_versions(
    state: St<'_>,
    repo_id: String,
    path: String,
) -> Res<ConflictVersions> {
    read(&state, &repo_id, move |g, r| {
        gitconflicts::conflict_versions(g, r, &path)
    })
    .await
}

/// Keeps one whole side of each path (`git checkout --ours|--theirs` + `git add`, or `git rm`).
#[tauri::command]
pub async fn accept_side(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    paths: Vec<String>,
    side: ConflictSide,
) -> Res<()> {
    write(&app, &state, &repo_id, move |g, r| {
        gitconflicts::accept_side(g, r, &paths, side)
    })
    .await
}

/// Writes a hand-made resolution; `resolved` also stages it. The three `expected*Oid` are the blob
/// ids of the versions the editor loaded; a missing one means "that version was absent". Any
/// difference from the index refuses the save. See `gitcore::conflicts`.
// Mirrors the PLAN.md argument list.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn save_resolution(
    app: AppHandle,
    state: St<'_>,
    repo_id: String,
    path: String,
    content: String,
    expected_ours_oid: Option<String>,
    expected_theirs_oid: Option<String>,
    expected_base_oid: Option<String>,
    resolved: bool,
) -> Res<()> {
    write(&app, &state, &repo_id, move |g, r| {
        gitconflicts::save_resolution(
            g,
            r,
            &path,
            &content,
            gitconflicts::ExpectedOids {
                ours: expected_ours_oid.as_deref(),
                theirs: expected_theirs_oid.as_deref(),
                base: expected_base_oid.as_deref(),
            },
            resolved,
        )
    })
    .await
}

// ------------------------------------------------------------------ workspace (continued)

/// Renames a project: trimmed, 1 to 80 characters, no control characters, not the name of another
/// project (ignoring case). The id stays. Saves the workspace and returns the updated project.
#[tauri::command]
pub async fn project_rename(state: St<'_>, project_id: String, name: String) -> Res<Project> {
    let st = state.inner().clone();
    blocking(move || st.rename_project(&project_id, &name)).await
}

// ------------------------------------------------------------------ git identity

/// The user name and email: global, those of the repository (`repo_id`, when given) and the ones git
/// uses for a commit there. Nothing is written.
#[tauri::command]
pub async fn identity_get(
    state: St<'_>,
    repo_id: Option<String>,
) -> Res<gitcore::identity::Identity> {
    match repo_id {
        Some(id) => read(&state, &id, |g, r| gitcore::identity::read(g, Some(r))).await,
        None => {
            let git = state.git.clone();
            blocking(move || gitcore::identity::read(&git, None).map_err(ApiError::from)).await
        }
    }
}

/// Sets `user.name` and/or `user.email` in the global config or in the config of the repository
/// (`scope` local needs `repo_id`). A field that is missing is left alone; a blank one removes the key.
/// Returns what `identity_get` would.
#[tauri::command]
pub async fn identity_set(
    app: AppHandle,
    state: St<'_>,
    scope: gitcore::IdentityScope,
    repo_id: Option<String>,
    name: Option<String>,
    email: Option<String>,
) -> Res<gitcore::identity::Identity> {
    let set = move |g: &Git, r: Option<&RepoInfo>| {
        gitcore::identity::set(g, scope, r, name.as_deref(), email.as_deref())
    };
    match (scope, repo_id) {
        // the config of the repository changes: serialized with its other writes
        (gitcore::IdentityScope::Local, Some(id)) => {
            write(&app, &state, &id, move |g, r| set(g, Some(r))).await
        }
        (_, Some(id)) => read(&state, &id, move |g, r| set(g, Some(r))).await,
        (_, None) => {
            let git = state.git.clone();
            blocking(move || set(&git, None).map_err(ApiError::from)).await
        }
    }
}

// ------------------------------------------------------------------ spell check

/// Is `word` spelled right in English or Spanish? If not, up to six suggestions (the text menu shows them).
/// The first call parses the bundled dictionaries (`spell.rs`), so it runs off the main thread like the rest.
#[tauri::command]
pub async fn spell_suggest(word: String) -> Res<crate::spell::SpellResult> {
    blocking(move || Ok(crate::spell::check(&word))).await
}

// ------------------------------------------------------------------ file manager

/// Opens a folder of an open project (its root, a repository, a folder of the sidebar) in the file
/// manager of the system: Explorer, Finder, or the default one of the Linux desktop.
#[tauri::command]
pub async fn open_folder(app: AppHandle, state: St<'_>, path: String) -> Res<()> {
    use tauri_plugin_opener::OpenerExt;
    let folder = crate::state::folder_in_workspace(&state.workspace_snapshot(), &path)?;
    app.opener()
        .open_path(folder.to_string_lossy(), None::<&str>)
        .map_err(|e| api_error(format!("Could not open the file manager: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use gitcore::{Project, Workspace};

    fn repo(id: &str) -> RepoInfo {
        RepoInfo {
            id: id.to_string(),
            name: id.to_string(),
            path: format!("/w/{id}"),
        }
    }

    #[test]
    fn a_global_ignore_write_tells_every_other_open_repo_once() {
        let project = |id: &str, repos: &[&str]| Project {
            id: id.to_string(),
            name: id.to_string(),
            path: format!("/w/{id}"),
            repos: repos.iter().map(|r| repo(r)).collect(),
        };
        let ws = Workspace {
            projects: vec![project("p1", &["a", "b"]), project("p2", &["b", "c"])],
            ..Workspace::default()
        };
        assert_eq!(other_repo_ids(&ws, "a"), vec!["b", "c"]);
        assert_eq!(other_repo_ids(&ws, "b"), vec!["a", "c"]);
        assert!(other_repo_ids(&Workspace::default(), "a").is_empty());
    }

    /// The frontend sends `expected` in camelCase; the optional hunk parameters can be absent.
    #[test]
    fn hunk_ref_is_camel_case_json() {
        let v = serde_json::json!({ "oldStart": 5, "oldLines": 0, "newStart": 6, "newLines": 2 });
        let h: HunkRef = serde_json::from_value(v).unwrap();
        assert_eq!(
            h,
            HunkRef {
                old_start: 5,
                old_lines: 0,
                new_start: 6,
                new_lines: 2,
                hash: None
            }
        );
        let back = serde_json::to_value(&h).unwrap();
        assert_eq!(back["oldStart"], 5);
        assert!(back.get("hash").is_none());
        let v = serde_json::json!({ "oldStart": 5, "oldLines": 0, "newStart": 6, "newLines": 2, "hash": "107351ed" });
        let h: HunkRef = serde_json::from_value(v).unwrap();
        assert_eq!(h.hash.as_deref(), Some("107351ed"));
        let none: Option<HunkRef> = serde_json::from_value(serde_json::Value::Null).unwrap();
        assert!(none.is_none());
    }
}
