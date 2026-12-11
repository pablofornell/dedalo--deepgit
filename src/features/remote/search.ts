/**
 * Pure logic of the "Search" view of the Remote files dialog (a search in the files of the branch, like the Search view
 * of VS Code): the match ranges of a line, the "files to include / exclude" lists, the result tree and its counts. The
 * backend (`api.revGrep`) gives matching lines only; the ranges to highlight are computed here with a JavaScript RegExp
 * built from the same options. A line the regex cannot be built for shows without highlight. Tested in `search.test.ts`.
 */
import type { GrepFile } from "../../api/types";

/** The text to find and its three options (the toggles of the search field). */
export interface SearchOptions {
  pattern: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

export interface Span {
  start: number;
  end: number;
}

export const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The RegExp that finds `o` in a line, or null when there is nothing to find or the regex is not valid in JavaScript.
 * A whole word is a match that is not touched by a letter, a digit or an underscore (the rule of the find widget).
 */
export function buildMatcher(o: SearchOptions): RegExp | null {
  if (o.pattern === "") return null;
  const flags = o.caseSensitive ? "g" : "gi";
  const body = o.regex ? o.pattern : escapeRegExp(o.pattern);
  const attempts: [string, string][] = o.wholeWord
    ? [
        [`(?<![\\p{L}\\p{N}_])(?:${body})(?![\\p{L}\\p{N}_])`, flags + "u"],
        [`(?<!\\w)(?:${body})(?!\\w)`, flags],
      ]
    : [
        [body, flags + "u"],
        [body, flags],
      ];
  // the unicode flag makes some valid expressions invalid (`\-`): it is tried first, then dropped
  for (const [source, f] of attempts) {
    try {
      return new RegExp(source, f);
    } catch {
      /* try the next one */
    }
  }
  return null;
}

/** The message for a regular expression that does not compile, or null (also for an empty pattern or the plain mode). */
export function regexError(o: SearchOptions): string | null {
  if (!o.regex || o.pattern === "") return null;
  try {
    new RegExp(o.pattern, "u");
    return null;
  } catch {
    /* maybe valid without the unicode flag */
  }
  try {
    new RegExp(o.pattern);
    return null;
  } catch (e) {
    const m = e instanceof Error ? e.message : "";
    const reason = m.replace(/^Invalid regular expression: /, "").replace(/^\/.*\/[a-z]*: /, "");
    return reason ? `Invalid regular expression: ${reason}` : "Invalid regular expression";
  }
}

/** Most matches of one line that are kept (a minified file line is cut at 1000 characters anyway). */
const MAX_SPANS = 50;

/** The matches of `matcher` in `text`, in order. Empty matches (`^`, `a*`) are left out. */
export function matchSpans(text: string, matcher: RegExp | null): Span[] {
  if (!matcher) return [];
  const spans: Span[] = [];
  matcher.lastIndex = 0;
  for (let m = matcher.exec(text); m && spans.length < MAX_SPANS; m = matcher.exec(text)) {
    if (m[0] === "") {
      matcher.lastIndex++;
      continue;
    }
    spans.push({ start: m.index, end: m.index + m[0].length });
  }
  matcher.lastIndex = 0;
  return spans;
}

/** Splits the "files to include / exclude" text at the commas that are not inside `{}`, trimmed, without empty parts. */
export function parseGlobs(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const c of text) {
    if (c === "{") depth++;
    else if (c === "}") depth = Math.max(0, depth - 1);
    if (c === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

/** How a result line is shown: leading white space cut, a long way to the first match cut with an ellipsis. */
export interface LinePreview {
  text: string;
  /** Matches in the coordinates of `text`. */
  spans: Span[];
  /** The text was cut at the left (the view puts an ellipsis before it). */
  cutLeft: boolean;
  /** The text was cut at the right. */
  cutRight: boolean;
}

/** Characters of context kept before the first match when the line is cut at the left. */
const LEAD = 24;
/** A match that starts after this many characters makes the line cut at the left. */
const LEAD_MAX = 40;
/** Longest preview text. */
const PREVIEW_MAX = 300;

export function previewLine(text: string, spans: readonly Span[]): LinePreview {
  let cut = text.length - text.trimStart().length;
  if (spans.length > 0 && spans[0].start - cut > LEAD_MAX) cut = spans[0].start - LEAD;
  let shown = text.slice(cut);
  let cutRight = false;
  if (shown.length > PREVIEW_MAX) {
    shown = shown.slice(0, PREVIEW_MAX);
    cutRight = true;
  }
  const moved: Span[] = [];
  for (const s of spans) {
    const start = Math.max(0, s.start - cut);
    const end = Math.min(shown.length, s.end - cut);
    if (start >= shown.length) break;
    if (end > start) moved.push({ start, end });
  }
  return { text: shown, spans: moved, cutLeft: cut > text.length - text.trimStart().length, cutRight };
}

/** The text of a preview as pieces: the matches (`hit`) and what is between them. */
export function previewPieces(p: LinePreview): { text: string; hit: boolean }[] {
  const out: { text: string; hit: boolean }[] = [];
  let at = 0;
  for (const s of p.spans) {
    if (s.start > at) out.push({ text: p.text.slice(at, s.start), hit: false });
    out.push({ text: p.text.slice(s.start, s.end), hit: true });
    at = s.end;
  }
  if (at < p.text.length) out.push({ text: p.text.slice(at), hit: false });
  return out;
}

// ---------------------------------------------------------------- the result tree

/** A file with results: a folder-like row. */
export interface ResultFile {
  kind: "file";
  /** `s:` + path. */
  id: string;
  path: string;
  name: string;
  /** The folder of the file, with a final "/" ("" at the top level). */
  dir: string;
  children: ResultMatch[];
}

/** One matching line. */
export interface ResultMatch {
  kind: "match";
  /** `m:` + path + NUL + line. */
  id: string;
  path: string;
  /** 1-based. */
  line: number;
  /** The first match in the line (columns of the whole line), or null when no match could be located. */
  first: Span | null;
  preview: LinePreview;
}

export type ResultNode = ResultFile | ResultMatch;

export const resultFileId = (path: string): string => `s:${path}`;
export const resultMatchId = (path: string, line: number): string => `m:${path}\0${line}`;

/** The result tree of a backend answer. `o` are the options the search ran with. */
export function buildResults(files: readonly GrepFile[], o: SearchOptions): ResultFile[] {
  const matcher = buildMatcher(o);
  return files
    .filter((f) => f.lines.length > 0)
    .map((f) => {
      const slash = f.path.lastIndexOf("/");
      return {
        kind: "file" as const,
        id: resultFileId(f.path),
        path: f.path,
        name: f.path.slice(slash + 1),
        dir: f.path.slice(0, slash + 1),
        children: f.lines.map((l): ResultMatch => {
          const spans = matchSpans(l.text, matcher);
          return {
            kind: "match",
            id: resultMatchId(f.path, l.line),
            path: f.path,
            line: l.line,
            first: spans[0] ?? null,
            preview: previewLine(l.text, spans),
          };
        }),
      };
    });
}

/** Every result line in order (the order of F4). */
export function flattenMatches(files: readonly ResultFile[]): ResultMatch[] {
  return files.flatMap((f) => f.children);
}

/** The result after (`dir` 1) or before (`dir` -1) `currentId`, wrapping around. The first / last one when nothing is current. */
export function stepResult(list: readonly ResultMatch[], currentId: string | null, dir: 1 | -1): ResultMatch | null {
  if (list.length === 0) return null;
  const i = currentId === null ? -1 : list.findIndex((m) => m.id === currentId);
  if (i < 0) return dir === 1 ? list[0] : list[list.length - 1];
  return list[(i + dir + list.length) % list.length];
}

/** "12 results in 3 files", "1 result in 1 file"; with "+" on the count when the search stopped at its limit. */
export function summaryText(lines: number, files: number, truncated: boolean): string {
  const n = (c: number, one: string, many: string) => `${c} ${c === 1 ? one : many}`;
  const results = `${lines}${truncated ? "+" : ""} ${lines === 1 && !truncated ? "result" : "results"}`;
  return `${results} in ${n(files, "file", "files")}`;
}
