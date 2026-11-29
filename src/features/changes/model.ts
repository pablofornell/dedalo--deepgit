/**
 * Pure logic of the Local changes view: the flat row model (repo / section / directory / file rows), the
 * directory tree with compressed single-child chains (DESIGN.md 5.9), range selection and the commit
 * message helpers. No Solid, no DOM: unit tested in `model.test.ts`.
 */
import type { FileChange, WorkingTree } from "../../api/types";
import type { StashFiles } from "../../state/dialogs";

export type Section = "conflicts" | "staged" | "unstaged";
export type ViewMode = "tree" | "flat";

export const SECTIONS: readonly Section[] = ["conflicts", "staged", "unstaged"];

/** The two zones of the view: "work" (conflicts and unstaged, on top) and "staged" (below). Both are always on screen. */
export type Pane = "work" | "staged";
export const PANES: readonly Pane[] = ["work", "staged"];
export const PANE_SECTIONS: Record<Pane, readonly Section[]> = { work: ["conflicts", "unstaged"], staged: ["staged"] };
export const PANE_TITLE: Record<Pane, string> = { work: "Unstaged", staged: "Staged" };
export const paneOfSection = (s: Section): Pane => (s === "staged" ? "staged" : "work");
export const SECTION_TITLE: Record<Section, string> = { conflicts: "Conflicts", staged: "Staged", unstaged: "Unstaged" };

/** Soft limit of the commit subject line (DESIGN.md 5.12). */
export const SUBJECT_LIMIT = 72;

/** One file of one repo in one section: what stage / unstage / discard act on. */
export interface FileItem {
  repoId: string;
  section: Section;
  file: FileChange;
}

export type Row =
  | { kind: "repo"; key: string; repoId: string; depth: 0; /** Files of the repo in this row's pane (all sections without a pane). */ count: number; pane?: Pane }
  | { kind: "section"; key: string; repoId: string; section: Section; depth: number; count: number; open: boolean }
  | { kind: "dir"; key: string; repoId: string; section: Section; depth: number; path: string; name: string; files: FileChange[]; open: boolean }
  | { kind: "file"; key: string; repoId: string; section: Section; depth: number; file: FileChange; tree: boolean };

// ---------------------------------------------------------------- keys

/** The repo row of the staged pane has its own key: the same repo appears once in each pane. */
export const repoKey = (repoId: string, pane: Pane = "work"): string => (pane === "staged" ? `r:${repoId}:staged` : `r:${repoId}`);
export const sectionKey = (repoId: string, s: Section): string => `s:${repoId}:${s}`;
export const dirKey = (repoId: string, s: Section, path: string): string => `d:${repoId}:${s}:${path}`;
export const fileKey = (repoId: string, s: Section, path: string): string => `f:${repoId}:${s}:${path}`;

/** File and directory rows can be selected; repo and section rows only collapse. */
export const isSelectableKey = (key: string): boolean => key.startsWith("f:") || key.startsWith("d:");

// ---------------------------------------------------------------- tree

export interface DirNode {
  kind: "dir";
  /** Full path of the (possibly compressed) directory, e.g. "src/refunds". */
  path: string;
  /** Label: the compressed chain, e.g. "src/refunds". */
  name: string;
  children: TreeNode[];
  /** Every file below this directory. */
  files: FileChange[];
}
export interface FileNode {
  kind: "file";
  file: FileChange;
}
export type TreeNode = DirNode | FileNode;

const byName = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true });

/** Sorts by path, case-insensitive (flat mode). */
export function sortFiles(files: readonly FileChange[]): FileChange[] {
  return [...files].sort((a, b) => byName(a.path, b.path));
}

/**
 * Builds the directory tree of `files`: directories first, then files, both alphabetical. A directory that
 * only contains one directory is merged with it (`src` + `refunds` -> `src/refunds`).
 */
export function buildTree(files: readonly FileChange[]): TreeNode[] {
  interface Mut {
    name: string;
    path: string;
    dirs: Map<string, Mut>;
    files: FileChange[];
  }
  const root: Mut = { name: "", path: "", dirs: new Map(), files: [] };
  for (const f of files) {
    const parts = f.path.split("/");
    let cur = root;
    for (let i = 0; i < parts.length - 1; i++) {
      let next = cur.dirs.get(parts[i]);
      if (!next) {
        next = { name: parts[i], path: cur.path ? `${cur.path}/${parts[i]}` : parts[i], dirs: new Map(), files: [] };
        cur.dirs.set(parts[i], next);
      }
      cur = next;
    }
    cur.files.push(f);
  }
  const convert = (m: Mut): DirNode => {
    let node = m;
    let name = m.name;
    // compress chains of directories that contain exactly one directory and nothing else
    while (node.files.length === 0 && node.dirs.size === 1) {
      const [only] = node.dirs.values();
      name = `${name}/${only.name}`;
      node = only;
    }
    const dirs = [...node.dirs.values()].sort((a, b) => byName(a.name, b.name)).map(convert);
    const kids: TreeNode[] = [...dirs, ...sortFiles(node.files).map((file): FileNode => ({ kind: "file", file }))];
    const all: FileChange[] = [];
    for (const k of kids) {
      if (k.kind === "dir") all.push(...k.files);
      else all.push(k.file);
    }
    return { kind: "dir", path: node.path, name, children: kids, files: all };
  };
  const dirs = [...root.dirs.values()].sort((a, b) => byName(a.name, b.name)).map(convert);
  return [...dirs, ...sortFiles(root.files).map((file): FileNode => ({ kind: "file", file }))];
}

// ---------------------------------------------------------------- rows

export interface RepoFiles {
  repoId: string;
  wt: WorkingTree;
}

export interface BuildInput {
  repos: readonly RepoFiles[];
  /** Show a repo row above each repo (multi-repo projects). */
  grouped: boolean;
  mode: ViewMode;
  /** Keys (`repoKey`, `sectionKey`, `dirKey`) of collapsed rows. */
  collapsed: ReadonlySet<string>;
  /**
   * Build the rows of one pane only: its sections, and a repo row only for repos that have files in it. The
   * Unstaged / Staged sections get no row of their own (the pane header says it); Conflicts keeps its row.
   * Without a pane every section is built.
   */
  pane?: Pane;
}

/** Files of a section of a working tree. */
export function sectionFiles(wt: WorkingTree, s: Section): FileChange[] {
  return s === "conflicts" ? wt.conflicted : s === "staged" ? wt.staged : wt.unstaged;
}

/** Flat list of every visible row, top to bottom. Sections without files have no row. */
export function buildRows(input: BuildInput): Row[] {
  const out: Row[] = [];
  const pane = input.pane;
  const sections = pane ? PANE_SECTIONS[pane] : SECTIONS;
  // a pane lists files straight under the repo row; only Conflicts keeps a header
  const headed = (section: Section): boolean => !pane || section === "conflicts";
  for (const { repoId, wt } of input.repos) {
    const count = sections.reduce((n, section) => n + sectionFiles(wt, section).length, 0);
    if (pane && count === 0) continue;
    const base = input.grouped ? 1 : 0;
    if (input.grouped) {
      const key = repoKey(repoId, pane);
      out.push({ kind: "repo", key, repoId, depth: 0, count, pane });
      if (input.collapsed.has(key)) continue;
    }
    for (const section of sections) {
      const files = sectionFiles(wt, section);
      if (files.length === 0) continue;
      const sKey = sectionKey(repoId, section);
      let depth = base;
      if (headed(section)) {
        const open = !input.collapsed.has(sKey);
        out.push({ kind: "section", key: sKey, repoId, section, depth, count: files.length, open });
        if (!open) continue;
        depth++;
      }
      if (input.mode === "flat") {
        for (const file of sortFiles(files)) {
          out.push({ kind: "file", key: fileKey(repoId, section, file.path), repoId, section, depth, file, tree: false });
        }
        continue;
      }
      const walk = (nodes: readonly TreeNode[], d: number): void => {
        for (const n of nodes) {
          if (n.kind === "file") {
            out.push({ kind: "file", key: fileKey(repoId, section, n.file.path), repoId, section, depth: d, file: n.file, tree: true });
            continue;
          }
          const key = dirKey(repoId, section, n.path);
          const dirOpen = !input.collapsed.has(key);
          out.push({ kind: "dir", key, repoId, section, depth: d, path: n.path, name: n.name, files: n.files, open: dirOpen });
          if (dirOpen) walk(n.children, d + 1);
        }
      };
      walk(buildTree(files), depth);
    }
  }
  return out;
}

// ---------------------------------------------------------------- collapse all folders

/** Prefix of the keys of folder rows (`dirKey`). */
const isDirKey = (key: string): boolean => key.startsWith("d:");

/** Keys of every folder row of both zones, as if nothing were collapsed. Empty in the flat layout (it has no folders). */
export function allDirKeys(repos: readonly RepoFiles[], mode: ViewMode): string[] {
  if (mode === "flat") return [];
  const keys = new Set<string>();
  for (const pane of PANES) {
    for (const row of buildRows({ repos, grouped: false, mode, collapsed: new Set<string>(), pane })) if (row.kind === "dir") keys.add(row.key);
  }
  return [...keys];
}

/** True when every folder in `dirKeys` is collapsed (and there is one): the button then offers "Expand all". */
export const allDirsCollapsed = (collapsed: ReadonlySet<string>, dirKeys: readonly string[]): boolean => dirKeys.length > 0 && dirKeys.every((k) => collapsed.has(k));

/** `collapsed` with every folder in `dirKeys` added. Repo and section rows keep their state. */
export const collapseDirs = (collapsed: ReadonlySet<string>, dirKeys: readonly string[]): Set<string> => new Set([...collapsed, ...dirKeys]);

/** `collapsed` without any folder (also the ones that no longer exist). Repo and section rows keep their state. */
export const expandDirs = (collapsed: ReadonlySet<string>): Set<string> => new Set([...collapsed].filter((k) => !isDirKey(k)));

/** Keys of every file row of the working trees, in every section (what exists, whether its row is visible or not). */
export function allFileKeys(repos: readonly RepoFiles[]): Set<string> {
  const keys = new Set<string>();
  for (const { repoId, wt } of repos) for (const section of SECTIONS) for (const f of sectionFiles(wt, section)) keys.add(fileKey(repoId, section, f.path));
  return keys;
}

/**
 * The visible row that hides `key` because it is collapsed: a folder above a file or folder, else the Conflicts header,
 * else the repo row. `null` when nothing in `rows` hides it. The cursor moves to that row after "Collapse all" instead
 * of jumping to an unrelated file. Keys are `f:<repo>:<section>:<path>` / `d:<repo>:<section>:<path>`.
 */
export function collapsedAncestorKey(key: string, rows: readonly Row[], collapsed: ReadonlySet<string>): string | null {
  if (!isSelectableKey(key)) return null;
  const [, repoId, section, ...rest] = key.split(":");
  const path = rest.join(":");
  for (const r of rows) {
    if (r.kind === "dir" && !r.open && r.repoId === repoId && r.section === section && path.startsWith(r.path + "/")) return r.key;
  }
  const head = rows.find((r) => r.kind === "section" && !r.open && r.repoId === repoId && r.section === section);
  if (head) return head.key;
  const repoRow = rows.find((r) => r.kind === "repo" && r.repoId === repoId && collapsed.has(r.key) && r.key === repoKey(repoId, section === "staged" ? "staged" : "work"));
  return repoRow?.key ?? null;
}

/** Files a row stands for: the file itself, or every file below a directory. Header rows have none. */
export function rowItems(row: Row): FileItem[] {
  if (row.kind === "file") return [{ repoId: row.repoId, section: row.section, file: row.file }];
  if (row.kind === "dir") return row.files.map((file) => ({ repoId: row.repoId, section: row.section, file }));
  return [];
}

/** Items of the selected keys, deduplicated (a directory and one of its files count once). */
export function selectedItems(rows: readonly Row[], selected: ReadonlySet<string>): FileItem[] {
  const seen = new Set<string>();
  const out: FileItem[] = [];
  for (const row of rows) {
    if (!selected.has(row.key)) continue;
    for (const it of rowItems(row)) {
      const k = fileKey(it.repoId, it.section, it.file.path);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(it);
    }
  }
  return out;
}

/**
 * Stash selection by repo. Conflicted files are left out (a path with unmerged entries cannot be stashed) and a
 * file that is in both panes counts once.
 */
export function stashFilesOf(items: readonly FileItem[]): Record<string, StashFiles> {
  const out: Record<string, StashFiles> = {};
  const seen = new Set<string>();
  for (const { repoId, section, file } of items) {
    const id = `${repoId}\0${file.path}`;
    if (section === "conflicts" || seen.has(id)) continue;
    seen.add(id);
    const pick = (out[repoId] ??= { paths: [], count: 0, untracked: 0 });
    pick.count++;
    if (file.status === "untracked") pick.untracked++;
    for (const p of [file.path, file.oldPath]) if (p && !pick.paths.includes(p)) pick.paths.push(p);
  }
  return out;
}

/** Groups items by repo, keeping order. */
export function groupByRepo(items: readonly FileItem[]): Map<string, FileItem[]> {
  const m = new Map<string, FileItem[]>();
  for (const it of items) {
    const l = m.get(it.repoId);
    if (l) l.push(it);
    else m.set(it.repoId, [it]);
  }
  return m;
}

// ---------------------------------------------------------------- selection

/** Selectable keys between two keys (inclusive, in either order). Empty when a key is not in `rows`. */
export function rangeKeys(rows: readonly Row[], a: string, b: string): string[] {
  const i = rows.findIndex((r) => r.key === a);
  const j = rows.findIndex((r) => r.key === b);
  if (i < 0 || j < 0) return [];
  const [from, to] = i <= j ? [i, j] : [j, i];
  return rows.slice(from, to + 1).filter((r) => isSelectableKey(r.key)).map((r) => r.key);
}

/**
 * After a reload removed `lostKey` (a file that was staged, a repo that became clean...), the nearest row that
 * still exists: first below, then above. Only selectable rows qualify (and, when given, rows that `accept` the key).
 * `null` when nothing is left.
 */
export function nearestSurvivor(oldKeys: readonly string[], lostKey: string, alive: ReadonlySet<string>, accept: (key: string) => boolean = () => true): string | null {
  const i = oldKeys.indexOf(lostKey);
  if (i < 0) return null;
  const ok = (k: string) => alive.has(k) && isSelectableKey(k) && accept(k);
  for (let k = i + 1; k < oldKeys.length; k++) if (ok(oldKeys[k])) return oldKeys[k];
  for (let k = i - 1; k >= 0; k--) if (ok(oldKeys[k])) return oldKeys[k];
  return null;
}

/** Pane a row key belongs to (`f:<repo>:<section>:...`, `d:`, `s:` and the repo rows of `repoKey`). */
export const paneOfKey = (key: string): Pane => (key.split(":")[2] === "staged" ? "staged" : "work");

/** Repo id inside a row key (`f:<repoId>:<section>:<path>`). */
export const repoIdOfKey = (key: string): string => key.split(":")[1] ?? "";

// ---------------------------------------------------------------- commit message

/** Length of the first line of a message, in characters. */
export function subjectLength(message: string): number {
  const nl = message.indexOf("\n");
  return [...(nl < 0 ? message : message.slice(0, nl))].length;
}

/** Label of the primary commit button (DESIGN.md 5.12). */
export function commitLabel(repoCount: number, amend: boolean): string {
  if (amend) return repoCount > 1 ? `Amend commit in ${repoCount} repos` : "Amend commit";
  return repoCount > 1 ? `Commit in ${repoCount} repos` : "Commit";
}
