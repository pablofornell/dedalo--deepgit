// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  type SearchOptions, buildMatcher, buildResults, flattenMatches, matchSpans, parseGlobs, previewLine, previewPieces, regexError, resultMatchId,
  stepResult, summaryText,
} from "./search";

const opts = (pattern: string, o: Partial<SearchOptions> = {}): SearchOptions => ({ pattern, caseSensitive: false, wholeWord: false, regex: false, ...o });
const spans = (text: string, o: SearchOptions) => matchSpans(text, buildMatcher(o));

describe("matchSpans", () => {
  it("finds every occurrence of a plain text, case ignored by default", () => {
    expect(spans("Foo foo FOO", opts("foo"))).toEqual([{ start: 0, end: 3 }, { start: 4, end: 7 }, { start: 8, end: 11 }]);
  });
  it("match case", () => {
    expect(spans("Foo foo FOO", opts("foo", { caseSensitive: true }))).toEqual([{ start: 4, end: 7 }]);
  });
  it("a plain text is literal: regex characters mean themselves", () => {
    expect(spans("a.b axb", opts("a.b"))).toEqual([{ start: 0, end: 3 }]);
    expect(spans("f(x) f(y)", opts("f(x)"))).toEqual([{ start: 0, end: 4 }]);
  });
  it("whole word: not touched by a letter, a digit or an underscore", () => {
    expect(spans("get getter _get get1 get.", opts("get", { wholeWord: true }))).toEqual([{ start: 0, end: 3 }, { start: 21, end: 24 }]);
    expect(spans("-foo- x-foo", opts("-foo", { wholeWord: true }))).toEqual([{ start: 0, end: 4 }]);
  });
  it("whole word with letters outside ASCII", () => {
    expect(spans("café cafés", opts("café", { wholeWord: true }))).toEqual([{ start: 0, end: 4 }]);
  });
  it("regex, with groups and alternation", () => {
    expect(spans("let a = 1; let b = 22;", opts("\\d+", { regex: true }))).toEqual([{ start: 8, end: 9 }, { start: 19, end: 21 }]);
    expect(spans("cat dog", opts("cat|dog", { regex: true }))).toHaveLength(2);
    expect(spans("ab", opts("(a)(b)", { regex: true }))).toEqual([{ start: 0, end: 2 }]);
  });
  it("whole word applies to a whole alternation", () => {
    expect(spans("cats cat", opts("cat|dog", { regex: true, wholeWord: true }))).toEqual([{ start: 5, end: 8 }]);
  });
  it("an expression that is only valid without the unicode flag still works", () => {
    expect(spans("a-b", opts("a\\-b", { regex: true }))).toEqual([{ start: 0, end: 3 }]);
  });
  it("leaves out empty matches and never loops", () => {
    expect(spans("abc", opts("x*", { regex: true }))).toEqual([]);
    expect(spans("abc", opts("^", { regex: true }))).toEqual([]);
  });
  it("is empty without a matcher", () => {
    expect(matchSpans("abc", null)).toEqual([]);
    expect(buildMatcher(opts(""))).toBeNull();
    expect(buildMatcher(opts("(", { regex: true }))).toBeNull();
  });
});

describe("regexError", () => {
  it("is null for a valid or a plain pattern", () => {
    expect(regexError(opts("a+", { regex: true }))).toBeNull();
    expect(regexError(opts("(", { regex: false }))).toBeNull();
    expect(regexError(opts("", { regex: true }))).toBeNull();
  });
  it("tells why an expression is invalid", () => {
    expect(regexError(opts("(", { regex: true }))).toMatch(/^Invalid regular expression/);
    expect(regexError(opts("[a", { regex: true }))).toMatch(/^Invalid regular expression/);
  });
});

describe("parseGlobs", () => {
  it("splits at commas, trims and drops empty parts", () => {
    expect(parseGlobs("*.ts, src/** ,, docs")).toEqual(["*.ts", "src/**", "docs"]);
    expect(parseGlobs("   ")).toEqual([]);
  });
  it("keeps the commas inside braces", () => {
    expect(parseGlobs("*.{ts,tsx}, docs/**")).toEqual(["*.{ts,tsx}", "docs/**"]);
  });
});

describe("previewLine", () => {
  it("cuts the leading white space and moves the matches", () => {
    const text = "    return foo(1);";
    const p = previewLine(text, spans(text, opts("foo")));
    expect(p.text).toBe("return foo(1);");
    expect(p.spans).toEqual([{ start: 7, end: 10 }]);
    expect(p.cutLeft).toBe(false);
  });
  it("cuts a long way to the first match, with some context kept", () => {
    const text = `${"x".repeat(100)}needle after`;
    const p = previewLine(text, spans(text, opts("needle")));
    expect(p.cutLeft).toBe(true);
    expect(p.text.startsWith("x".repeat(24) + "needle")).toBe(true);
    expect(p.text.slice(p.spans[0].start, p.spans[0].end)).toBe("needle");
  });
  it("keeps only what fits and drops the matches beyond it", () => {
    const text = `a ${"b".repeat(500)} a`;
    const p = previewLine(text, spans(text, opts("a", { caseSensitive: true, wholeWord: true })));
    expect(p.text.length).toBe(300);
    expect(p.cutRight).toBe(true);
    expect(p.spans).toEqual([{ start: 0, end: 1 }]);
  });
  it("drops a match that was inside the cut white space", () => {
    const p = previewLine("   x", [{ start: 0, end: 3 }]);
    expect(p.spans).toEqual([]);
    expect(p.text).toBe("x");
  });
  it("splits the text into pieces", () => {
    const p = previewLine("a foo b foo", [{ start: 2, end: 5 }, { start: 8, end: 11 }]);
    expect(previewPieces(p)).toEqual([
      { text: "a ", hit: false }, { text: "foo", hit: true }, { text: " b ", hit: false }, { text: "foo", hit: true },
    ]);
    expect(previewPieces(previewLine("plain", []))).toEqual([{ text: "plain", hit: false }]);
  });
});

describe("results", () => {
  const files = [
    { path: "src/a.ts", lines: [{ line: 3, text: "  const foo = 1;" }, { line: 9, text: "foo()" }] },
    { path: "README.md", lines: [{ line: 1, text: "# Foo" }] },
    { path: "empty.txt", lines: [] },
  ];
  const tree = buildResults(files, opts("foo"));
  it("groups by file, with the folder apart and the first match of each line", () => {
    expect(tree.map((f) => f.path)).toEqual(["src/a.ts", "README.md"]);
    expect(tree[0]).toMatchObject({ name: "a.ts", dir: "src/", id: "s:src/a.ts" });
    expect(tree[1]).toMatchObject({ name: "README.md", dir: "" });
    expect(tree[0].children[0]).toMatchObject({ line: 3, first: { start: 8, end: 11 }, id: resultMatchId("src/a.ts", 3) });
    expect(tree[0].children[0].preview.text).toBe("const foo = 1;");
  });
  it("a line the regex cannot locate has no highlight", () => {
    const t = buildResults(files, opts("(", { regex: true }));
    expect(t[0].children[0].first).toBeNull();
    expect(t[0].children[0].preview.spans).toEqual([]);
  });
  it("steps through the lines in order and wraps around", () => {
    const list = flattenMatches(tree);
    expect(list.map((m) => m.line)).toEqual([3, 9, 1]);
    expect(stepResult(list, null, 1)?.line).toBe(3);
    expect(stepResult(list, null, -1)?.line).toBe(1);
    expect(stepResult(list, list[1].id, 1)?.path).toBe("README.md");
    expect(stepResult(list, list[2].id, 1)?.line).toBe(3);
    expect(stepResult(list, list[0].id, -1)?.path).toBe("README.md");
    expect(stepResult([], null, 1)).toBeNull();
  });
  it("writes the summary", () => {
    expect(summaryText(12, 3, false)).toBe("12 results in 3 files");
    expect(summaryText(1, 1, false)).toBe("1 result in 1 file");
    expect(summaryText(5000, 87, true)).toBe("5000+ results in 87 files");
  });
});
