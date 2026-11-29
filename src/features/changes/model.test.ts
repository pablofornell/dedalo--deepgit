// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { FileChange, WorkingTree } from "../../api/types";
import {
  allDirKeys, allDirsCollapsed, allFileKeys, buildRows, collapsedAncestorKey, buildTree, collapseDirs, commitLabel, expandDirs, dirKey, fileKey, groupByRepo, nearestSurvivor, paneOfKey, rangeKeys, repoKey, rowItems, sectionKey,
  selectedItems, stashFilesOf, subjectLength, type Row,
} from "./model";

const file = (path: string, status: FileChange["status"] = "modified"): FileChange => ({
  path, oldPath: null, status, additions: 1, deletions: 0, binary: false,
});
const wt = (staged: string[], unstaged: string[], conflicted: string[] = []): WorkingTree => ({
  repoId: "r1", staged: staged.map((p) => file(p)), unstaged: unstaged.map((p) => file(p)), conflicted: conflicted.map((p) => file(p, "conflicted")),
});

describe("buildTree", () => {
  it("compresses single-child chains and sorts directories first", () => {
    const tree = buildTree([file("src/refunds/a.rs"), file("src/refunds/b.rs"), file("README.md"), file("docs/x/y/z.md")]);
    expect(tree.map((n) => (n.kind === "dir" ? `dir:${n.name}` : `file:${n.file.path}`))).toEqual(["dir:docs/x/y", "dir:src/refunds", "file:README.md"]);
    const refunds = tree[1];
    expect(refunds.kind === "dir" && refunds.path).toBe("src/refunds");
    expect(refunds.kind === "dir" && refunds.files.length).toBe(2);
  });

  it("does not merge a directory that also has files", () => {
    const tree = buildTree([file("src/main.rs"), file("src/util/mod.rs")]);
    expect(tree).toHaveLength(1);
    const src = tree[0];
    expect(src.kind === "dir" && src.name).toBe("src");
    expect(src.kind === "dir" && src.children.map((c) => (c.kind === "dir" ? c.name : c.file.path))).toEqual(["util", "src/main.rs"]);
  });
});

describe("buildRows", () => {
  const base = { grouped: true, mode: "tree" as const, collapsed: new Set<string>() };

  it("emits repo, section, dir and file rows in order, conflicts first", () => {
    const rows = buildRows({ ...base, repos: [{ repoId: "r1", wt: wt(["a/x.ts"], ["b.ts"], ["c.ts"]) }] });
    expect(rows.map((r) => r.kind)).toEqual(["repo", "section", "file", "section", "dir", "file", "section", "file"]);
    expect(rows.filter((r) => r.kind === "section").map((r) => (r.kind === "section" ? r.section : ""))).toEqual(["conflicts", "staged", "unstaged"]);
  });

  it("flat mode lists files without directories and skips empty sections", () => {
    const rows = buildRows({ ...base, mode: "flat", grouped: false, repos: [{ repoId: "r1", wt: wt([], ["z/b.ts", "a.ts"]) }] });
    expect(rows.map((r) => r.key)).toEqual([sectionKey("r1", "unstaged"), fileKey("r1", "unstaged", "a.ts"), fileKey("r1", "unstaged", "z/b.ts")]);
  });

  it("hides the children of collapsed repos and sections", () => {
    const repos = [{ repoId: "r1", wt: wt(["a.ts"], ["b.ts"]) }];
    expect(buildRows({ ...base, repos, collapsed: new Set([repoKey("r1")]) }).map((r) => r.kind)).toEqual(["repo"]);
    const rows = buildRows({ ...base, repos, collapsed: new Set([sectionKey("r1", "staged")]) });
    expect(rows.map((r) => r.kind)).toEqual(["repo", "section", "section", "file"]);
  });
});

describe("buildRows by pane", () => {
  const base = { grouped: true, mode: "flat" as const, collapsed: new Set<string>() };
  const repos = [{ repoId: "r1", wt: wt(["s.ts"], ["u.ts"], ["c.ts"]) }, { repoId: "r2", wt: wt(["t.ts"], []) }];

  it("the work pane has the conflicts section and the unstaged files straight under the repo row", () => {
    const rows = buildRows({ ...base, repos, pane: "work" });
    expect(rows.map((r) => r.key)).toEqual([repoKey("r1"), sectionKey("r1", "conflicts"), fileKey("r1", "conflicts", "c.ts"), fileKey("r1", "unstaged", "u.ts")]);
    const repo = rows[0];
    expect(repo.kind === "repo" && repo.count).toBe(2);
  });

  it("the staged pane lists only the repos that have staged files, with their own repo keys", () => {
    const rows = buildRows({ ...base, repos, pane: "staged" });
    expect(rows.map((r) => r.key)).toEqual([repoKey("r1", "staged"), fileKey("r1", "staged", "s.ts"), repoKey("r2", "staged"), fileKey("r2", "staged", "t.ts")]);
    expect(repoKey("r1", "staged")).not.toBe(repoKey("r1", "work"));
  });

  it("a repo without files in a pane has no row there, and an empty pane has no rows at all", () => {
    expect(buildRows({ ...base, repos: [repos[1]], pane: "work" })).toEqual([]);
    expect(buildRows({ ...base, repos: [], pane: "staged" })).toEqual([]);
  });

  it("collapsing a repo in one pane leaves the other pane alone", () => {
    const collapsed = new Set([repoKey("r1")]);
    expect(buildRows({ ...base, repos, collapsed, pane: "work" }).map((r) => r.kind)).toEqual(["repo"]);
    expect(buildRows({ ...base, repos, collapsed, pane: "staged" }).map((r) => r.kind)).toEqual(["repo", "file", "repo", "file"]);
  });

  it("a single repo (not grouped) lists the files without a repo row, at depth 0 in tree mode", () => {
    const rows = buildRows({ grouped: false, mode: "tree", collapsed: new Set(), repos: [repos[0]], pane: "work" });
    expect(rows.map((r) => r.kind)).toEqual(["section", "file", "file"]);
    expect(rows[2].depth).toBe(0);
  });

  it("paneOfKey tells the pane of every kind of key", () => {
    expect(paneOfKey(fileKey("r1", "staged", "a.ts"))).toBe("staged");
    expect(paneOfKey(fileKey("r1", "unstaged", "a.ts"))).toBe("work");
    expect(paneOfKey(fileKey("r1", "conflicts", "a.ts"))).toBe("work");
    expect(paneOfKey(dirKey("r1", "staged", "src"))).toBe("staged");
    expect(paneOfKey(sectionKey("r1", "conflicts"))).toBe("work");
    expect(paneOfKey(repoKey("r1"))).toBe("work");
    expect(paneOfKey(repoKey("r1", "staged"))).toBe("staged");
  });
});

describe("stashFilesOf", () => {
  const item = (repoId: string, section: "staged" | "unstaged" | "conflicts", f: FileChange) => ({ repoId, section, file: f });

  it("collects paths by repo, counts files and untracked files", () => {
    const picks = stashFilesOf([item("r1", "unstaged", file("a.ts")), item("r1", "unstaged", file("n.ts", "untracked")), item("r2", "staged", file("b.ts"))]);
    expect(picks).toEqual({ r1: { paths: ["a.ts", "n.ts"], count: 2, untracked: 1 }, r2: { paths: ["b.ts"], count: 1, untracked: 0 } });
  });

  it("brings the old path of a rename and counts the rename once", () => {
    const renamed: FileChange = { ...file("new.ts", "renamed"), oldPath: "old.ts" };
    expect(stashFilesOf([item("r1", "staged", renamed)])).toEqual({ r1: { paths: ["new.ts", "old.ts"], count: 1, untracked: 0 } });
  });

  it("leaves conflicted files out and counts a file that is in both panes once", () => {
    const picks = stashFilesOf([item("r1", "conflicts", file("c.ts", "conflicted")), item("r1", "staged", file("a.ts")), item("r1", "unstaged", file("a.ts"))]);
    expect(picks).toEqual({ r1: { paths: ["a.ts"], count: 1, untracked: 0 } });
    expect(stashFilesOf([item("r1", "conflicts", file("c.ts", "conflicted"))])).toEqual({});
    expect(stashFilesOf([])).toEqual({});
  });
});

describe("selection helpers", () => {
  const rows: Row[] = buildRows({ grouped: false, mode: "tree", collapsed: new Set(), repos: [{ repoId: "r1", wt: wt([], ["a/1.ts", "a/2.ts", "b.ts"]) }] });

  it("rowItems of a directory are all its files; selectedItems deduplicates", () => {
    const dir = rows.find((r) => r.kind === "dir") as Row;
    expect(rowItems(dir).map((i) => i.file.path)).toEqual(["a/1.ts", "a/2.ts"]);
    const sel = new Set([dir.key, fileKey("r1", "unstaged", "a/1.ts"), fileKey("r1", "unstaged", "b.ts")]);
    expect(selectedItems(rows, sel).map((i) => i.file.path)).toEqual(["a/1.ts", "a/2.ts", "b.ts"]);
  });

  it("rangeKeys skips header rows and works backwards", () => {
    const first = fileKey("r1", "unstaged", "a/1.ts");
    const last = fileKey("r1", "unstaged", "b.ts");
    expect(rangeKeys(rows, last, first)).toEqual([first, fileKey("r1", "unstaged", "a/2.ts"), last]);
    expect(rangeKeys(rows, "nope", first)).toEqual([]);
  });

  it("nearestSurvivor prefers the row below, then above", () => {
    const keys = ["f:1", "f:2", "f:3", "f:4"];
    expect(nearestSurvivor(keys, "f:2", new Set(["f:1", "f:3", "f:4"]))).toBe("f:3");
    expect(nearestSurvivor(keys, "f:4", new Set(["f:1", "f:2"]))).toBe("f:2");
    expect(nearestSurvivor(keys, "f:2", new Set())).toBeNull();
    expect(nearestSurvivor(keys, "gone", new Set(keys))).toBeNull();
    expect(nearestSurvivor(keys, "f:2", new Set(keys), (k) => k !== "f:3")).toBe("f:4");
  });

  it("groupByRepo keeps order", () => {
    const items = [
      { repoId: "a", section: "staged" as const, file: file("1") },
      { repoId: "b", section: "staged" as const, file: file("2") },
      { repoId: "a", section: "staged" as const, file: file("3") },
    ];
    const g = groupByRepo(items);
    expect([...g.keys()]).toEqual(["a", "b"]);
    expect(g.get("a")?.map((i) => i.file.path)).toEqual(["1", "3"]);
  });
});

describe("commit message helpers", () => {
  it("measures the subject line only", () => {
    expect(subjectLength("Fix it\n\nlong body ".repeat(10))).toBe(6);
    expect(subjectLength("")).toBe(0);
    expect(subjectLength("héllo")).toBe(5);
  });
  it("labels the primary button", () => {
    expect(commitLabel(1, false)).toBe("Commit");
    expect(commitLabel(3, false)).toBe("Commit in 3 repos");
    expect(commitLabel(1, true)).toBe("Amend commit");
    expect(commitLabel(2, true)).toBe("Amend commit in 2 repos");
  });
});

describe("collapse all folders", () => {
  const repos = [{ repoId: "r1", wt: wt(["src/a/x.ts", "top.ts"], ["src/a/y.ts", "src/b/z.ts", "docs/m/n/o.md"]) }];

  it("lists the folders of both zones and none in the flat layout", () => {
    expect(allDirKeys(repos, "tree").sort()).toEqual([
      dirKey("r1", "staged", "src/a"),
      dirKey("r1", "unstaged", "docs/m/n"),
      dirKey("r1", "unstaged", "src"),
      dirKey("r1", "unstaged", "src/a"),
      dirKey("r1", "unstaged", "src/b"),
    ].sort());
    expect(allDirKeys(repos, "flat")).toEqual([]);
  });

  it("includes nested folders that sit under a collapsed parent", () => {
    expect(allDirKeys(repos, "tree")).toContain(dirKey("r1", "unstaged", "src/b"));
  });

  it("collapses every folder, so only the top level rows remain", () => {
    const keys = allDirKeys(repos, "tree");
    const collapsed = collapseDirs(new Set<string>(), keys);
    expect(allDirsCollapsed(collapsed, keys)).toBe(true);
    const rows = buildRows({ repos, grouped: false, mode: "tree", collapsed, pane: "work" });
    expect(rows.map((r) => r.kind)).toEqual(["dir", "dir"]);
  });

  it("expands every folder but keeps repo and section state", () => {
    const keep = [repoKey("r1"), sectionKey("r1", "conflicts")];
    const collapsed = expandDirs(new Set([...keep, dirKey("r1", "unstaged", "src"), dirKey("r2", "staged", "old")]));
    expect([...collapsed].sort()).toEqual([...keep].sort());
  });

  it("is not 'all collapsed' while a folder is open, or without folders", () => {
    const keys = allDirKeys(repos, "tree");
    expect(allDirsCollapsed(new Set(keys.slice(1)), keys)).toBe(false);
    expect(allDirsCollapsed(new Set<string>(), [])).toBe(false);
  });
});

describe("collapsedAncestorKey", () => {
  const repos = [{ repoId: "r1", wt: wt(["top.ts"], ["src/a/x.ts", "src/a/y.ts", "src/b/z.ts", "root.ts"], ["c.ts"]) }];
  const rowsOf = (collapsed: Set<string>, grouped = false) => buildRows({ repos, grouped, mode: "tree", collapsed });

  it("points at the collapsed folder that hides a file", () => {
    const collapsed = collapseDirs(new Set<string>(), allDirKeys(repos, "tree"));
    const rows = rowsOf(collapsed);
    expect(rows.some((r) => r.key === fileKey("r1", "unstaged", "src/a/x.ts"))).toBe(false);
    expect(collapsedAncestorKey(fileKey("r1", "unstaged", "src/a/x.ts"), rows, collapsed)).toBe(dirKey("r1", "unstaged", "src"));
  });

  it("points at the nearest collapsed folder when only an inner one is collapsed", () => {
    const collapsed = new Set([dirKey("r1", "unstaged", "src/a")]);
    expect(collapsedAncestorKey(fileKey("r1", "unstaged", "src/a/y.ts"), rowsOf(collapsed), collapsed)).toBe(dirKey("r1", "unstaged", "src/a"));
  });

  it("does not mix sections or similar names, and is null for a visible row", () => {
    const collapsed = new Set([dirKey("r1", "unstaged", "src/a")]);
    const rows = rowsOf(collapsed);
    expect(collapsedAncestorKey(fileKey("r1", "unstaged", "src/ab/x.ts"), rows, collapsed)).toBeNull();
    expect(collapsedAncestorKey(fileKey("r1", "staged", "src/a/x.ts"), rows, collapsed)).toBeNull();
    expect(collapsedAncestorKey(fileKey("r1", "unstaged", "root.ts"), rows, collapsed)).toBeNull();
  });

  it("falls back to a collapsed section header or repo row", () => {
    const sec = new Set([sectionKey("r1", "conflicts")]);
    expect(collapsedAncestorKey(fileKey("r1", "conflicts", "c.ts"), rowsOf(sec), sec)).toBe(sectionKey("r1", "conflicts"));
    const repo = new Set([repoKey("r1")]);
    expect(collapsedAncestorKey(fileKey("r1", "unstaged", "root.ts"), rowsOf(repo, true), repo)).toBe(repoKey("r1"));
  });

  it("lists the files that exist in every section", () => {
    expect([...allFileKeys(repos)].sort()).toEqual(
      [fileKey("r1", "staged", "top.ts"), fileKey("r1", "conflicts", "c.ts"), ...["src/a/x.ts", "src/a/y.ts", "src/b/z.ts", "root.ts"].map((p) => fileKey("r1", "unstaged", p))].sort(),
    );
  });
});
