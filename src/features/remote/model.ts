/**
 * Pure helpers of the Remote files dialog: which branch to show first, the folder tree of a revision (with the paths
 * that only the disk has, when asked), the text filter, counts and sizes. Tested in `model.test.ts`.
 */
import type { LocalOnlyKind, Refs, RevTree, RevTreeFile } from "../../api/types";

/** A folder of the tree. */
export interface RemoteDir {
  kind: "dir";
  /** `d:` + path. */
  id: string;
  name: string;
  path: string;
  children: RemoteNode[];
  /** Files of the revision inside (all depths). */
  files: number;
  /** Files inside that the disk holds differently (modified or missing). */
  changed: number;
  /** Paths inside that only the disk has (shown only with "Show local-only files"). */
  localOnly: number;
}

/** A file of the revision, or a path that only the disk has. */
export interface RemoteFile {
  kind: "file";
  /** `f:` + path. */
  id: string;
  name: string;
  path: string;
  /** The entry of the revision; null for a local-only path. */
  entry: RevTreeFile | null;
  /** Why the disk has it and the revision has not; null for a file of the revision. */
  localOnly: LocalOnlyKind | null;
  /** A whole ignored folder (a local-only path that ends with "/"). */
  folder: boolean;
}

export type RemoteNode = RemoteDir | RemoteFile;

export const remoteFileId = (path: string): string => `f:${path}`;

/**
 * The revision to show first: the upstream of the checked-out branch, else the remote branch with the same name,
 * else `origin/main`, `origin/master`, `origin/develop` or `origin/trunk`, else the first remote branch. Null when the
 * repository has no remote branch.
 */
export function defaultRev(refs: Refs): string | null {
  const remotes = refs.remote;
  if (remotes.length === 0) return null;
  const has = (full: string) => remotes.some((r) => r.fullName === full);
  const head = refs.local.find((b) => b.isHead);
  if (head?.upstream && !head.gone && has(head.upstream)) return head.upstream;
  if (head) {
    const same = remotes.find((r) => r.remote === "origin" && r.name === head.name) ?? remotes.find((r) => r.name === head.name);
    if (same) return same.fullName;
  }
  for (const n of ["main", "master", "develop", "trunk"]) if (has(`origin/${n}`)) return `origin/${n}`;
  return (remotes.find((r) => r.remote === "origin") ?? remotes[0]).fullName;
}

export interface RevOption {
  value: string;
  label: string;
  icon: "remote" | "branch" | "branchCurrent" | "tag";
}

/** What the revision picker offers: the remote branches first (the point of the dialog), then local branches and tags. */
export function revOptions(refs: Refs | null, current: string | null): RevOption[] {
  const out: RevOption[] = [];
  const seen = new Set<string>();
  const push = (o: RevOption) => {
    if (seen.has(o.value)) return;
    seen.add(o.value);
    out.push(o);
  };
  for (const r of refs?.remote ?? []) push({ value: r.fullName, label: r.fullName, icon: "remote" });
  for (const b of refs?.local ?? []) push({ value: b.name, label: `${b.name} (local)`, icon: b.isHead ? "branchCurrent" : "branch" });
  for (const t of refs?.tags ?? []) push({ value: t.name, label: `${t.name} (tag)`, icon: "tag" });
  // A revision that is gone from the refs (a remote branch pruned by a fetch) stays pickable, so the picker never shows nothing.
  if (current && !seen.has(current)) out.unshift({ value: current, label: current, icon: "remote" });
  return out;
}

/** True when the revision names a remote branch of `refs`. */
export function isRemoteRev(refs: Refs | null, rev: string): boolean {
  return !!refs?.remote.some((r) => r.fullName === rev);
}

const byName = (a: RemoteNode, b: RemoteNode): number => {
  const ad = a.kind === "dir" || a.folder;
  const bd = b.kind === "dir" || b.folder;
  if (ad !== bd) return ad ? -1 : 1;
  return a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
};

/** A text query matches a path when every word of it is in the path (case ignored). */
export function matchesQuery(path: string, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const p = path.toLowerCase();
  return words.every((w) => p.includes(w));
}

export interface BuiltTree {
  roots: RemoteNode[];
  /** Every folder id: expand them all while a query is active. */
  dirIds: string[];
  /** Files of the revision that the query keeps. */
  shownFiles: number;
  /** Local-only paths that the query keeps (0 when they are not shown). */
  shownLocal: number;
}

/**
 * The folder tree of `tree.files`, plus `tree.localOnly` when `showLocal` is set, kept to the paths that match
 * `query`. Folders come first, then files, by name (numbers in order). A folder that keeps nothing is left out.
 */
export function buildRemoteTree(tree: Pick<RevTree, "files" | "localOnly">, showLocal: boolean, query: string): BuiltTree {
  interface Raw {
    name: string;
    path: string;
    dirs: Map<string, Raw>;
    leaves: RemoteFile[];
  }
  const root: Raw = { name: "", path: "", dirs: new Map(), leaves: [] };
  const place = (path: string, leaf: Omit<RemoteFile, "kind" | "id" | "name" | "path">): void => {
    const clean = path.endsWith("/") ? path.slice(0, -1) : path;
    const parts = clean.split("/");
    const name = parts.pop() as string;
    let node = root;
    for (const part of parts) {
      let next = node.dirs.get(part);
      if (!next) {
        next = { name: part, path: node.path ? `${node.path}/${part}` : part, dirs: new Map(), leaves: [] };
        node.dirs.set(part, next);
      }
      node = next;
    }
    node.leaves.push({ kind: "file", id: remoteFileId(path), name, path, ...leaf });
  };

  let shownFiles = 0;
  let shownLocal = 0;
  for (const f of tree.files) {
    if (!matchesQuery(f.path, query)) continue;
    shownFiles++;
    place(f.path, { entry: f, localOnly: null, folder: false });
  }
  if (showLocal) {
    for (const l of tree.localOnly) {
      if (!matchesQuery(l.path, query)) continue;
      shownLocal++;
      place(l.path, { entry: null, localOnly: l.kind, folder: l.path.endsWith("/") });
    }
  }

  const dirIds: string[] = [];
  const convert = (raw: Raw): RemoteDir => {
    const children: RemoteNode[] = [...[...raw.dirs.values()].map(convert), ...raw.leaves].sort(byName);
    let files = 0;
    let changed = 0;
    let localOnly = 0;
    for (const c of children) {
      if (c.kind === "dir") {
        files += c.files;
        changed += c.changed;
        localOnly += c.localOnly;
      } else if (c.entry) {
        files++;
        if (c.entry.local !== "same") changed++;
      } else {
        localOnly++;
      }
    }
    const id = `d:${raw.path}`;
    dirIds.push(id);
    return { kind: "dir", id, name: raw.name, path: raw.path, children, files, changed, localOnly };
  };
  const top = convert(root);
  dirIds.pop(); // the root itself is not a row
  return { roots: top.children, dirIds, shownFiles, shownLocal };
}

export interface TreeCounts {
  files: number;
  modified: number;
  missing: number;
  added: number;
  untracked: number;
  ignored: number;
}

/** How many files the revision has, and how the disk differs. */
export function treeCounts(tree: Pick<RevTree, "files" | "localOnly">): TreeCounts {
  const c: TreeCounts = { files: tree.files.length, modified: 0, missing: 0, added: 0, untracked: 0, ignored: 0 };
  for (const f of tree.files) {
    if (f.local === "modified") c.modified++;
    else if (f.local === "missing") c.missing++;
  }
  for (const l of tree.localOnly) c[l.kind]++;
  return c;
}

/** "0 B", "980 B", "1.4 KB", "12 KB", "3.2 MB" (1 KB = 1024 B). */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let v = bytes / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${v < 10 ? v.toFixed(1).replace(/\.0$/, "") : Math.round(v)} ${units[u]}`;
}

/** The backend reads at most this many bytes of a file. */
export const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;

/** Text that git would call binary: a NUL character in the first 8000 characters. */
export function looksBinary(text: string): boolean {
  return text.slice(0, 8000).includes("\0");
}

/** The lines of a text, tabs shown as 4 spaces, without the empty line after a last line break. */
export function previewLines(text: string): string[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines.map((l) => (l.includes("\t") ? l.replace(/\t/g, "    ") : l));
}

/** The width of the widest line, in characters (for the horizontal scroll of the preview). */
export function widestLine(lines: readonly string[]): number {
  let w = 0;
  for (const l of lines) if (l.length > w) w = l.length;
  return w;
}

/** What a local state means, for tooltips and the preview header. */
export function localStateText(f: RemoteFile, rev: string): string {
  if (f.localOnly === "added") return `Tracked on this computer, but not in ${rev}`;
  if (f.localOnly === "untracked") return `Untracked: only on this computer, not in ${rev}`;
  if (f.localOnly === "ignored") return f.folder ? `Ignored folder: only on this computer, not in ${rev}` : `Ignored: only on this computer, not in ${rev}`;
  if (f.entry?.local === "modified") return `Different on this computer than in ${rev}`;
  if (f.entry?.local === "missing") return `In ${rev}, but not on this computer`;
  return `The same on this computer as in ${rev}`;
}
