/**
 * Projects, the active project, its repos, the repo filter of the log and the per-repo summaries.
 *
 *   const repos = () => workspace.projects.find(...)   // use the helpers below instead:
 *   <For each={projectRepos()}>{(r) => <span>{r.name} {summary(r.id)?.branch}</span>}</For>
 *   selectOnlyRepo(repoId)           // log filter
 *   void refreshSummaries();         // all repos of the active project, throttled
 *
 * Summaries refresh by themselves (throttled) when a `repo-changed` event arrives.
 */
import { batch, createMemo, createRoot, createSignal } from "solid-js";
import { createStore, produce, reconcile } from "solid-js/store";
import * as api from "../api/tauri";
import { validateProjectName } from "../api/projectName";
import { ERR_NO_REPOSITORY, type CloneResult, type Project, type RepoInfo, type RepoSummary } from "../api/types";
import { clearProjectAlerts } from "./alerts";
import { withProjectBusy } from "./busy";
import { dirtyCount } from "./changesScope";
import { createBatchRefresher } from "./coalesce";
import { subscribeRepoChanged } from "./events";
import { loadPersisted, savePersisted } from "./persist";
import { focusKey, resolveFocus } from "./projectFocus";
import { sidebarOrder } from "./repoTree";

// ---------------------------------------------------------------- projects

interface WorkspaceState {
  projects: Project[];
  activeProjectId: string | null;
  loaded: boolean;
}

const [workspace, setWorkspace] = createStore<WorkspaceState>({ projects: [], activeProjectId: null, loaded: false });
export { workspace };

/** The active project, or undefined when the workspace has none (the app shows `Welcome`). */
export const activeProject = (): Project | undefined => workspace.projects.find((p) => p.id === workspace.activeProjectId);

/** Orders projects by name: case-insensitive, numbers in numeric order (the same compare as the sidebar), then by path. */
export const compareProjects = (a: Project, b: Project): number =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }) || a.path.localeCompare(b.path);

/** The projects for every list in the UI (the switcher): sorted by name. `workspace.projects` keeps the order of the workspace file. */
export const sortedProjects = (): Project[] => [...workspace.projects].sort(compareProjects);

/** Repos of the active project, in sidebar order (folders first, then names; ITERATION-3 1.1). The combined graph orders its lanes the same way. */
export const projectRepos: () => RepoInfo[] = createRoot(() => createMemo(() => sidebarOrder(activeProject()?.repos ?? [])));

/** True when the active project has more than one repo. */
export const isMultiRepo = (): boolean => projectRepos().length > 1;

/** Finds a repo of any project by id. */
export function repoById(repoId: string): RepoInfo | undefined {
  for (const p of workspace.projects) {
    const r = p.repos.find((x) => x.id === repoId);
    if (r) return r;
  }
  return undefined;
}

/** Loads the workspace from the backend (once at startup) and the summaries of the active project. */
export async function loadWorkspace(): Promise<void> {
  const ws = await withProjectBusy("Opening the workspace…", () => api.workspaceLoad());
  batch(() => {
    setWorkspace({ projects: ws.projects, activeProjectId: ws.activeProjectId ?? ws.projects[0]?.id ?? null, loaded: true });
    projectSwitched();
  });
  await withProjectBusy(loadingLabel(activeProject()?.name), () => refreshSummaries());
}

/** Text of the busy indicator while a project loads. */
const loadingLabel = (name: string | undefined): string => (name ? `Loading ${name}…` : "Loading project…");

/**
 * Opens the folder picker (or uses `path`) and adds the folder as a project. Resolves to the project, or null when cancelled.
 * A folder with no repository is not an error: the user is asked whether to initialize one (`InitRepositoryDialog`), and
 * Cancel adds nothing. Every "add a project" entry point (Welcome, switcher, sidebar, palette) goes through here.
 */
export async function addProject(path?: string): Promise<Project | null> {
  const chosen = path ?? (await (await import("../api/dialog")).pickFolder("Add project folder"));
  if (!chosen) return null;
  let project: Project;
  let initialized: { folder: string; branch: string } | null = null;
  try {
    project = await withProjectBusy("Scanning the folder for repositories…", () => api.projectAdd(chosen));
  } catch (e) {
    if (api.toApiError(e).code !== ERR_NO_REPOSITORY) throw e;
    const info = await api.projectInitInfo(chosen);
    // loaded here: the dialog and toast modules pull in the UI components, which state modules (and their tests) do not need
    const { showDialog } = await import("./dialogs");
    const answer = await showDialog("initRepository", { info });
    if (!answer) return null;
    project = answer.project;
    initialized = { folder: info.name, branch: answer.branch };
  }
  setWorkspace(
    produce((s) => {
      const i = s.projects.findIndex((p) => p.id === project.id);
      if (i >= 0) s.projects[i] = project;
      else s.projects.push(project);
    }),
  );
  await setActiveProject(project.id);
  if (initialized) (await import("../components/ui/Toast")).toast({ kind: "success", title: `Initialized a repository in ${initialized.folder}`, body: `Branch ${initialized.branch}.` });
  return project;
}

/** Counts the "make this project active" requests: only the answer of the latest one may change the screen. */
let activeSeq = 0;
let activeQueue: Promise<void> = Promise.resolve();

/**
 * Asks the backend to make a project active. The calls run one after the other in the order of the clicks, so the project
 * the backend saves is the last one clicked (two parallel calls could finish in either order). Returns the request number
 * (compare with `activeSeq`) and the answer.
 */
function requestActive(projectId: string): [number, Promise<Project>] {
  const seq = ++activeSeq;
  const result = activeQueue.then(() => api.projectSetActive(projectId));
  activeQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return [seq, result];
}

/**
 * Makes a project the active one. The backend answers with the project as it is now (repos that stopped being repositories
 * are gone, repositories made in its folder since it was last open join it) and the store takes that. The busy indicator shows while it
 * works (`withProjectBusy`). A project with no repository left opens with an empty list; the sidebar offers `git init`.
 */
export async function setActiveProject(projectId: string): Promise<void> {
  await withProjectBusy(loadingLabel(workspace.projects.find((p) => p.id === projectId)?.name), async () => {
    const [seq, request] = requestActive(projectId);
    const fresh = await request;
    // A later switch (quick clicks A then B) owns the screen: this answer is dropped, so the last click wins.
    if (seq !== activeSeq) return;
    // one step: the sidebar sees the new project together with its restored focus, not the old project's focused repo
    batch(() => {
      if (fresh) setWorkspace("projects", (p) => p.id === projectId, reconcile(fresh));
      setWorkspace("activeProjectId", projectId);
      projectSwitched();
    });
    await refreshSummaries();
  });
}

/**
 * Removes a project from the list (the folder and its repositories stay on disk). When it was the active project, the next
 * one in the sorted list opens (the previous one when it was the last); with none left the shell shows `Welcome`.
 */
export async function removeProject(projectId: string): Promise<void> {
  // Let a switch that is still running land first, so `wasActive` and the successor are read from the screen it leaves.
  await activeQueue;
  const sorted = sortedProjects();
  const at = sorted.findIndex((p) => p.id === projectId);
  const next = at < 0 ? undefined : (sorted[at + 1] ?? sorted[at - 1]);
  const wasActive = workspace.activeProjectId === projectId;
  await api.projectRemove(projectId);
  clearProjectAlerts(projectId);
  // The removal is done: the store, the selection and the repo filter follow in one step, before any other await.
  batch(() => {
    setWorkspace(
      produce((s) => {
        s.projects = s.projects.filter((p) => p.id !== projectId);
        if (wasActive) s.activeProjectId = next?.id ?? null;
      }),
    );
    if (wasActive) projectSwitched();
    else restoreRepoFilter();
  });
  await withProjectBusy(loadingLabel(wasActive ? next?.name : undefined), async () => {
    if (wasActive && next) {
      // The backend saved its own successor (file order); tell it the sorted one. When this fails the project is removed
      // all the same and the UI is right, so the failure is not reported as a failed removal.
      try {
        const [seq, request] = requestActive(next.id);
        const fresh = await request;
        // only while it is still the project on screen and no later switch started
        if (fresh && seq === activeSeq && workspace.activeProjectId === next.id) {
          batch(() => {
            setWorkspace("projects", (p) => p.id === next.id, reconcile(fresh));
            restoreRepoFilter();
          });
        }
      } catch {
        /* the next start picks the first project instead */
      }
    }
    await refreshSummaries();
  });
}

/**
 * Re-discovers the repos of a project: a repo whose `.git` was removed leaves the list, a folder that is a repository again
 * joins it. Resolves to the project as it is now (`repos` is empty when the folder holds no repository any more); rejects
 * when the project folder no longer exists. The busy indicator shows while it scans.
 */
export async function rescanProject(projectId: string): Promise<Project> {
  const name = workspace.projects.find((p) => p.id === projectId)?.name;
  return withProjectBusy(name ? `Rescanning ${name}…` : "Rescanning project…", async () => {
    const project = await api.projectRescan(projectId);
    batch(() => {
      setWorkspace("projects", (p) => p.id === projectId, reconcile(project));
      restoreRepoFilter();
    });
    await refreshSummaries();
    return project;
  });
}

/**
 * `rescanProject` with a toast for the result, for every "Rescan project" entry (switcher, sidebar, palette). Never rejects.
 * A folder that holds no repository any more is a warning that points at the sidebar, where `git init` is offered.
 */
export async function rescanProjectNotify(projectId: string): Promise<void> {
  const name = workspace.projects.find((p) => p.id === projectId)?.name ?? "the project";
  // loaded here: the toast module pulls in the UI components, which state modules (and their tests) do not need
  const { toast } = await import("../components/ui/Toast");
  try {
    const project = await rescanProject(projectId);
    if (project.repos.length === 0) {
      toast({ kind: "warning", title: `No Git repository found in ${project.name}`, body: "The folder is not a repository any more (its .git folder may have been removed). Initialize one from the sidebar.", projectId });
    } else {
      toast({ kind: "success", title: `Rescanned ${project.name}`, body: `${project.repos.length} ${project.repos.length === 1 ? "repository" : "repositories"} found.` });
    }
  } catch (e) {
    toast({ kind: "error", title: api.toApiError(e).message || `Could not rescan ${name}`, projectId });
  }
}

/**
 * Takes in what `cloneRepo` made: the rescanned or new project replaces / joins the store and becomes the active one,
 * with the new repo in the log filter and focused.
 */
export async function adoptClonedProject(result: CloneResult): Promise<void> {
  const { project } = result;
  setWorkspace(
    produce((s) => {
      const i = s.projects.findIndex((p) => p.id === project.id);
      if (i >= 0) s.projects[i] = project;
      else s.projects.push(project);
    }),
  );
  if (workspace.activeProjectId !== project.id) {
    await requestActive(project.id)[1];
    batch(() => {
      setWorkspace("activeProjectId", project.id);
      projectSwitched();
    });
  } else {
    restoreRepoFilter();
  }
  const added = project.repos.find((r) => r.path === result.path);
  if (added) {
    if (!selectedIds().includes(added.id)) setSelectedRepoIds([...selectedIds(), added.id]);
    setFocusedRepoId(added.id);
  }
  await refreshSummaries();
}

/** Why `name` cannot be the new name of project `projectId` (the backend's rules, checked while the user types), or null. */
export function projectNameError(projectId: string, name: string): string | null {
  return validateProjectName(name, workspace.projects, projectId).error ?? null;
}

/**
 * Renames a project; the backend validates the name and saves the workspace. The id does not change, so the log filter,
 * the selection and every saved per-project state stay; the title bar, the sidebar, the switcher and Welcome show the new
 * name at once. Rejects with the backend error.
 */
export async function renameProject(projectId: string, name: string): Promise<Project> {
  const updated = await api.projectRename(projectId, name);
  setWorkspace("projects", (p) => p.id === projectId, "name", updated.name);
  return updated;
}

// ---------------------------------------------------------------- repo filter (log scope)

const [selectedIds, setSelectedIds] = createSignal<string[]>([]);

const switchListeners = new Set<() => void>();

/**
 * Calls `cb` whenever the active project changes (switch, removal of the active project, first load). `state/selection.ts`
 * uses it to drop the commit/file/changes-repo selection of the old project.
 */
export function onActiveProjectChanged(cb: () => void): () => void {
  switchListeners.add(cb);
  return () => switchListeners.delete(cb);
}

/**
 * The active project is another one now: resets selection (via listeners) and brings back the repo filter and the focused
 * repo the user left in that project. Nothing is opened or focused that was not.
 */
function projectSwitched(): void {
  batch(() => {
    switchListeners.forEach((cb) => cb());
    restoreRepoFilter();
  });
}

function filterKey(): string {
  return "repoFilter." + (workspace.activeProjectId ?? "none");
}

function restoreRepoFilter(): void {
  const all = projectRepos().map((r) => r.id);
  const saved = loadPersisted<string[] | null>(filterKey(), null);
  const valid = saved ? all.filter((id) => saved.includes(id)) : [];
  setSelectedIds(valid.length > 0 ? valid : all);
  setFocusedRepoIdRaw(resolveFocus(all, focusedRepoId(), loadPersisted<string | null>(focusKey(workspace.activeProjectId), null)));
}

/** Repo ids shown in the log and the changes view (the "Repos: 5 of 12" filter). Never empty when the project has repos. */
export const selectedRepoIds = (): string[] => selectedIds();

/** Replaces the repo filter. An empty list means "all". */
export function setSelectedRepoIds(ids: string[]): void {
  const all = projectRepos().map((r) => r.id);
  const next = all.filter((id) => ids.includes(id)); // sidebar order, whatever the order of `ids`
  const value = next.length > 0 ? next : all;
  setSelectedIds(value);
  savePersisted(filterKey(), value);
}

/** Adds or removes one repo from the filter (keeps at least one). */
export function toggleRepo(repoId: string): void {
  const cur = selectedIds();
  if (cur.includes(repoId)) {
    if (cur.length > 1) setSelectedRepoIds(cur.filter((id) => id !== repoId));
  } else {
    // keep sidebar order
    setSelectedRepoIds(projectRepos().map((r) => r.id).filter((id) => id === repoId || cur.includes(id)));
  }
}

/** The log shows only this repo ("Only this"; click on the repo spine). */
export function selectOnlyRepo(repoId: string): void {
  setSelectedRepoIds([repoId]);
}

export function selectAllRepos(): void {
  setSelectedRepoIds(projectRepos().map((r) => r.id));
}

/** True when the filter hides at least one repo of the project. */
export const isRepoFilterActive = (): boolean => selectedIds().length < projectRepos().length;

/** Repos that pass the filter, in sidebar order. */
export const selectedRepos = (): RepoInfo[] => projectRepos().filter((r) => selectedIds().includes(r.id));

// ---------------------------------------------------------------- focused repo

const [focusedRepoId, setFocusedRepoIdRaw] = createSignal<string | null>(null);

/**
 * The repo that single-repo commands apply to (title bar branch widget, status bar, Ctrl+Shift+K).
 * Selecting a commit or clicking a repo in the sidebar focuses it.
 */
export const focusedRepo = (): RepoInfo | undefined => {
  const id = focusedRepoId();
  return projectRepos().find((r) => r.id === id) ?? projectRepos()[0];
};
export const focusedRepoIdSignal = focusedRepoId;
/**
 * Focuses a repo of the active project; ids that are not in it (e.g. left over from another project) are ignored. The
 * focus is saved for the project, so a project switch gives it back.
 */
export function setFocusedRepoId(repoId: string | null): void {
  if (repoId !== null && !projectRepos().some((r) => r.id === repoId)) return;
  setFocusedRepoIdRaw(repoId);
  if (repoId !== null && workspace.activeProjectId) savePersisted(focusKey(workspace.activeProjectId), repoId);
}

// ---------------------------------------------------------------- summaries

const [summaries, setSummaries] = createStore<Record<string, RepoSummary>>({});

/** Latest summary of a repo (branch, ahead/behind, dirty counts, operation state), or undefined before the first load. */
export const summary = (repoId: string): RepoSummary | undefined => summaries[repoId];

/** Sums over the repos of the active project: what the Pull / Push buttons and the Local changes badge show. */
export const projectTotals = createRoot(() =>
  createMemo(() => {
    let ahead = 0;
    let behind = 0;
    let changes = 0;
    let conflicted = 0;
    let operations = 0;
    for (const r of projectRepos()) {
      const s = summaries[r.id];
      if (!s) continue;
      ahead += s.ahead;
      behind += s.behind;
      changes += dirtyCount(s);
      conflicted += s.conflicted;
      if (s.state !== "clean") operations++;
    }
    return { ahead, behind, changes, conflicted, operations };
  }),
);

let timer: ReturnType<typeof setTimeout> | undefined;
let lastRun = 0;
const THROTTLE_MS = 300;

async function fetchSummaries(ids: string[]): Promise<void> {
  try {
    const list = await api.repoSummaries(ids);
    batch(() => {
      for (const s of list) setSummaries(s.repoId, reconcile(s));
    });
  } catch {
    /* a failed background refresh keeps the previous values */
  }
}

const refresher = createBatchRefresher(fetchSummaries, () => {
  lastRun = Date.now();
});

/**
 * Reloads summaries now. Without arguments: every repo of the active project.
 * Calls that arrive while one is running are merged into the next run.
 */
export function refreshSummaries(repoIds?: string[]): Promise<void> {
  return refresher.run(repoIds ?? projectRepos().map((r) => r.id));
}

function scheduleRefresh(repoId: string): void {
  refresher.add(repoId);
  if (timer !== undefined) return;
  const wait = Math.max(0, THROTTLE_MS - (Date.now() - lastRun));
  timer = setTimeout(() => {
    timer = undefined;
    void refreshSummaries([]);
  }, wait);
}

// Refresh summaries when a repo changes (throttled).
subscribeRepoChanged(scheduleRefresh);
