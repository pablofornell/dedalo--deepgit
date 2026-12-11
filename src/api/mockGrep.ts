// The search in the files of a revision (`rev_grep`) for the mock: the same rules as
// `crates/gitcore/src/tree.rs` (`git grep` on the commit, VS Code style globs), in JavaScript.
import { byBytes } from "./mockFiles";
import type { GrepFile, GrepQuery, GrepResult } from "./types";

/** Most matching lines a search returns. */
export const MAX_GREP_LINES = 5000;
/** Characters kept of a matching line. */
const MAX_GREP_LINE_CHARS = 1000;

/** `a.{ts,tsx}` -> `a.ts`, `a.tsx`. An unbalanced brace stays as it is. */
export function expandBraces(glob: string): string[] {
  const open = glob.indexOf("{");
  if (open < 0) return [glob];
  let depth = 0;
  let close = -1;
  const commas: number[] = [];
  for (let i = open; i < glob.length; i++) {
    const c = glob[i];
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) {
        close = i;
        break;
      }
    } else if (c === "," && depth === 1) commas.push(i);
  }
  if (close < 0) return [glob];
  const head = glob.slice(0, open);
  const tail = glob.slice(close + 1);
  const starts = [open + 1, ...commas.map((c) => c + 1)];
  const ends = [...commas, close];
  const out: string[] = [];
  starts.forEach((a, i) => {
    for (const alt of expandBraces(glob.slice(a, ends[i]))) out.push(...expandBraces(`${head}${alt}${tail}`));
  });
  return out;
}

/** The git pathspec globs of one VS Code style glob (`pathspecs` of tree.rs, without the magic). */
export function globBases(glob: string): string[] {
  const out: string[] = [];
  for (const raw of expandBraces(glob.trim())) {
    const anchored = raw.startsWith("/") || raw.startsWith("./");
    const g = raw.replace(/^(\.\/)+/, "").replace(/^\/+/, "").replace(/\/+$/, "");
    if (g === "") continue;
    const base = anchored || g.includes("/") || g.startsWith("**") ? g : `**/${g}`;
    out.push(base);
    if (!base.endsWith("**")) out.push(`${base}/**`);
  }
  return out;
}

/** git's `:(glob)` matching: `*` and `?` stay inside a folder, `**` crosses folders (`**` + "/" also matches no folder). */
function globRegex(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        const atStart = i === 0 || glob[i - 1] === "/";
        if (atStart && glob[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else if (atStart && i + 2 === glob.length) {
          re += ".*";
          i += 1;
        } else {
          re += "[^/]*";
          i += 1;
        }
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else re += c.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "s");
}

const matcher = (globs: string[]): ((path: string) => boolean) => {
  const res = globs.flatMap(globBases).map(globRegex);
  return (path) => res.some((r) => r.test(path));
};

/** Searches `files` (path to text), sorted by path. Binary files (a NUL in the first 8000 bytes) are skipped by the caller. */
export function grepFiles(files: Iterable<readonly [string, string]>, q: GrepQuery, limit = MAX_GREP_LINES): GrepResult {
  if (q.pattern === "") return { files: [], truncated: false };
  if (/[\n\r\0]/.test(q.pattern)) throw { message: "The search text cannot contain a line break." };
  const source = q.regex ? q.pattern : q.pattern.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  let re: RegExp;
  try {
    re = new RegExp(q.wholeWord ? `(?<!\\w)(?:${source})(?!\\w)` : source, q.caseSensitive ? "u" : "iu");
  } catch (e) {
    throw { message: `Invalid regular expression: ${(e as Error).message}` };
  }
  const included = matcher(q.include);
  const excluded = matcher(q.exclude);
  const useInclude = q.include.some((g) => globBases(g).length > 0);
  const sorted = [...files].sort((a, b) => byBytes(a[0], b[0]));
  const found: GrepFile[] = [];
  let count = 0;
  for (const [path, text] of sorted) {
    if (useInclude && !included(path)) continue;
    if (excluded(path)) continue;
    const lines: GrepFile["lines"] = [];
    const all = text.split("\n");
    if (all[all.length - 1] === "") all.pop();
    for (let i = 0; i < all.length; i++) {
      const line = all[i].endsWith("\r") ? all[i].slice(0, -1) : all[i];
      if (!re.test(line)) continue;
      if (count >= limit) {
        if (lines.length > 0) found.push({ path, lines });
        return { files: found, truncated: true };
      }
      count++;
      lines.push({ line: i + 1, text: [...line].slice(0, MAX_GREP_LINE_CHARS).join("") });
    }
    if (lines.length > 0) found.push({ path, lines });
  }
  return { files: found, truncated: false };
}
