/** Pure helpers of the File history dialog (no DOM, no store): the file picker's filter and the notes of a row. */
import type { FileHistoryEntry } from "../../api/types";

/** The picker shows at most this many matches (the list is virtual, but a huge repo has 100 000 files). */
export const MAX_PICKER_RESULTS = 300;

/** Every word of the query must appear in the path (case-insensitive, in any order). Files whose name starts with the first word come first, then those whose name has it, then the others (shorter paths first). */
export function filterFiles(files: readonly string[], query: string, limit = MAX_PICKER_RESULTS): string[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return files.slice(0, limit);
  const first = words[0];
  const ranked: { path: string; rank: number }[] = [];
  for (const path of files) {
    const lower = path.toLowerCase();
    if (!words.every((w) => lower.includes(w))) continue;
    const name = lower.slice(lower.lastIndexOf("/") + 1);
    ranked.push({ path, rank: name.startsWith(first) ? 0 : name.includes(first) ? 1 : 2 });
  }
  // `sort` is stable: files of the same rank and length keep the order of the list (by path).
  ranked.sort((a, b) => a.rank - b.rank || a.path.length - b.path.length);
  return ranked.slice(0, limit).map((r) => r.path);
}

/** A typed path that is not in the file list can still be tried (a file that was deleted has history but is not on disk). */
export function typedPathOption(files: readonly string[], query: string): string | null {
  const path = query.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (path === "" || path.startsWith("/") || path.split("/").includes("..")) return null;
  return files.includes(path) ? null : path;
}

/** The second note of a row: what the commit did to the file's name, or the name the file had then. Null when the name did not change. */
export function pathNote(entry: FileHistoryEntry, currentPath: string): string | null {
  if (entry.oldPath) return `renamed from ${entry.oldPath}`;
  if (entry.path !== currentPath) return `as ${entry.path}`;
  return null;
}

/** "12 commits", or "200+ commits" while older ones are not loaded yet. */
export function countLabel(loaded: number, hasMore: boolean): string {
  return `${loaded}${hasMore ? "+" : ""} ${loaded === 1 && !hasMore ? "commit" : "commits"}`;
}
