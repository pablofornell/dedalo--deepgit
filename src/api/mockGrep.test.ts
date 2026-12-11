// @vitest-environment node
// The mock of `rev_grep` follows the Rust one (crates/gitcore/tests/tree.rs): git grep on the files of a revision, VS Code style globs.
import { describe, expect, it } from "vitest";
import { mockInvoke } from "./mock";
import { expandBraces, globBases, grepFiles } from "./mockGrep";
import type { GrepQuery, GrepResult, Workspace } from "./types";

const call = <T>(cmd: string, args?: Record<string, unknown>) => mockInvoke(cmd, args) as Promise<T>;

const q = (pattern: string, over: Partial<GrepQuery> = {}): GrepQuery => ({
  pattern, caseSensitive: true, wholeWord: false, regex: false, include: [], exclude: [], ...over,
});

const FILES: [string, string][] = [
  ["top.ts", "foo at the root\r\n"],
  ["src/main.ts", "const Foo = 1;\nlet foobar = 2;\nfoo();\n"],
  ["src/deep/util.ts", "export const foo = 3;\n"],
  ["src/style.css", "a { foo: bar }\n"],
  ["docs/readme.md", "# Foo\nnothing here\n"],
];
const hits = (r: GrepResult) => r.files.flatMap((f) => f.lines.map((l) => `${f.path}:${l.line}`));
const paths = (r: GrepResult) => r.files.map((f) => f.path);

describe("mock rev_grep: the search", () => {
  it("finds a literal, groups the lines by file and sorts the files", () => {
    const r = grepFiles(FILES, q("foo"));
    expect(hits(r)).toEqual(["src/deep/util.ts:1", "src/main.ts:2", "src/main.ts:3", "src/style.css:1", "top.ts:1"]);
    expect(r.files[1].lines[0].text).toBe("let foobar = 2;");
    expect(r.files[3].lines[0].text).toBe("foo at the root");
    expect(r.truncated).toBe(false);
  });

  it("reads the literal as text, even with a dash or regex characters", () => {
    const files: [string, string][] = [["a.txt", "x.y\nxzy\n-v flag\n(open\n"]];
    expect(hits(grepFiles(files, q("x.y")))).toEqual(["a.txt:1"]);
    expect(hits(grepFiles(files, q("-v")))).toEqual(["a.txt:3"]);
    expect(hits(grepFiles(files, q("(open")))).toEqual(["a.txt:4"]);
  });

  it("honours case and whole word", () => {
    expect(hits(grepFiles(FILES, q("foo", { caseSensitive: false }))).length).toBe(7);
    expect(hits(grepFiles(FILES, q("foo", { wholeWord: true })))).toEqual(["src/deep/util.ts:1", "src/main.ts:3", "src/style.css:1", "top.ts:1"]);
  });

  it("reads a regular expression and refuses an invalid one", () => {
    expect(hits(grepFiles(FILES, q("^(let|const) \\w+ =", { regex: true })))).toEqual(["src/main.ts:1", "src/main.ts:2"]);
    expect(() => grepFiles(FILES, q("(unclosed", { regex: true }))).toThrowError(expect.objectContaining({ message: expect.stringMatching(/^Invalid regular expression/) }));
  });

  it("gives nothing for an empty pattern or no match", () => {
    expect(grepFiles(FILES, q(""))).toEqual({ files: [], truncated: false });
    expect(grepFiles(FILES, q("zzz-not-there"))).toEqual({ files: [], truncated: false });
  });

  it("cuts long lines on a character", () => {
    const r = grepFiles([["long.txt", `needle ${"é".repeat(1500)}\n`]], q("needle"));
    expect([...r.files[0].lines[0].text].length).toBe(1000);
  });

  it("stops at the limit, and exactly the limit is not truncated", () => {
    const files: [string, string][] = [["a.txt", "hit 1\nhit 2\nhit 3\n"], ["b.txt", "hit 4\nhit 5\n"]];
    const cut = grepFiles(files, q("hit"), 4);
    expect(cut.truncated).toBe(true);
    expect(hits(cut)).toEqual(["a.txt:1", "a.txt:2", "a.txt:3", "b.txt:1"]);
    expect(grepFiles(files, q("hit"), 5).truncated).toBe(false);
  });
});

describe("mock rev_grep: globs", () => {
  const run = (include: string[], exclude: string[]) => paths(grepFiles(FILES, q("foo", { include, exclude })));

  it("matches a bare pattern in any folder, a folder for what is inside it, and expands braces", () => {
    expect(run(["*.ts"], [])).toEqual(["src/deep/util.ts", "src/main.ts", "top.ts"]);
    expect(run(["src/**"], [])).toEqual(["src/deep/util.ts", "src/main.ts", "src/style.css"]);
    expect(run(["deep"], [])).toEqual(["src/deep/util.ts"]);
    expect(run(["src"], ["*.css"])).toEqual(["src/deep/util.ts", "src/main.ts"]);
    expect(run(["*.{css,md}"], [])).toEqual(["src/style.css"]);
    expect(run([], ["src/**"])).toEqual(["top.ts"]);
    expect(run(["*.ts"], ["src/deep"])).toEqual(["src/main.ts", "top.ts"]);
    expect(run(["  "], ["src", ""])).toEqual(["top.ts"]);
  });

  it("builds the same pathspecs as the Rust side", () => {
    expect(globBases("*.ts")).toEqual(["**/*.ts", "**/*.ts/**"]);
    expect(globBases("src/**")).toEqual(["src/**"]);
    expect(globBases("/docs/")).toEqual(["docs", "docs/**"]);
    expect(expandBraces("a{b,c{d,e}}f")).toEqual(["abf", "acdf", "acef"]);
    expect(expandBraces("a{b")).toEqual(["a{b"]);
  });
});

describe("mock rev_grep: the command", () => {
  async function repoNamed(name: string): Promise<string> {
    const ws = await call<Workspace>("workspace_load");
    const repo = ws.projects.flatMap((p) => p.repos).find((r) => r.name === name);
    if (!repo) throw new Error(`no repo ${name}`);
    return repo.id;
  }

  it("searches the files of the revision, binary pictures left out", async () => {
    const repoId = await repoNamed("api-gateway");
    const r = await call<GrepResult>("rev_grep", { repoId, rev: "HEAD", query: q("RefundStatus") });
    expect(paths(r)).toContain("src/refunds/controller.rs");
    expect(paths(r).some((p) => p.endsWith(".png"))).toBe(false);
    const only = await call<GrepResult>("rev_grep", { repoId, rev: "HEAD", query: q("RefundStatus", { include: ["tests/**"], exclude: ["*.md"] }) });
    expect(paths(only).every((p) => p.startsWith("tests/"))).toBe(true);
  });

  it("refuses an unknown revision and an invalid regex", async () => {
    const repoId = await repoNamed("api-gateway");
    await expect(call("rev_grep", { repoId, rev: "origin/nope", query: q("x") })).rejects.toMatchObject({ message: expect.stringContaining("origin/nope") });
    await expect(call("rev_grep", { repoId, rev: "HEAD", query: q("(", { regex: true }) })).rejects.toMatchObject({ message: expect.stringMatching(/^Invalid regular expression/) });
  });
});
