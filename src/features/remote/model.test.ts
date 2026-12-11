import { describe, expect, it } from "vitest";
import type { Refs, RevTreeFile } from "../../api/types";
import {
  buildRemoteTree, defaultRev, formatSize, isMarkdownPath, looksBinary, matchesQuery, revOptions, treeCounts, type RemoteDir,
} from "./model";

const refs = (over: Partial<Refs> = {}): Refs => ({ local: [], remote: [], tags: [], stashes: [], remotes: [], submodules: [], ...over });
const local = (name: string, isHead: boolean, upstream: string | null = null, gone = false) => ({ name, oid: "a", upstream, ahead: 0, behind: 0, isHead, gone });
const remote = (fullName: string) => {
  const i = fullName.indexOf("/");
  return { remote: fullName.slice(0, i), name: fullName.slice(i + 1), fullName, oid: "b" };
};
const file = (path: string, local: RevTreeFile["local"] = "same"): RevTreeFile => ({ path, kind: "file", size: 10, local });

describe("defaultRev", () => {
  it("takes the upstream of the checked-out branch", () => {
    expect(defaultRev(refs({ local: [local("feat", true, "origin/feat")], remote: [remote("origin/main"), remote("origin/feat")] }))).toBe("origin/feat");
  });
  it("skips a gone upstream and takes the remote branch with the same name, then main", () => {
    expect(defaultRev(refs({ local: [local("dev", true, "origin/dev", true)], remote: [remote("origin/main"), remote("origin/dev")] }))).toBe("origin/dev");
    expect(defaultRev(refs({ local: [local("topic", true)], remote: [remote("origin/x"), remote("origin/master")] }))).toBe("origin/master");
  });
  it("falls back to the first origin branch, and is null without a remote branch", () => {
    expect(defaultRev(refs({ local: [local("topic", true)], remote: [remote("fork/a"), remote("origin/z")] }))).toBe("origin/z");
    expect(defaultRev(refs({ local: [local("main", true)] }))).toBeNull();
  });
});

describe("revOptions", () => {
  it("lists remote branches first, then local branches and tags, and keeps a revision that is gone", () => {
    const r = refs({ local: [local("main", true)], remote: [remote("origin/main")], tags: [{ name: "v1", oid: "c", annotated: false }] });
    expect(revOptions(r, "origin/old").map((o) => o.label)).toEqual(["origin/old", "origin/main", "main (local)", "v1 (tag)"]);
  });
});

describe("buildRemoteTree", () => {
  const tree = {
    files: [file("README.md"), file("src/a.ts", "modified"), file("src/lib/b.ts"), file("src/lib/c.ts", "missing")],
    localOnly: [
      { path: "build/", kind: "ignored" as const },
      { path: "notes.txt", kind: "untracked" as const },
      { path: "src/new.ts", kind: "added" as const },
    ],
  };

  it("builds folders first, counts the files that differ, and hides the local-only paths by default", () => {
    const b = buildRemoteTree(tree, false, "");
    expect(b.roots.map((n) => n.name)).toEqual(["src", "README.md"]);
    const src = b.roots[0] as RemoteDir;
    expect(src.files).toBe(3);
    expect(src.changed).toBe(2);
    expect(src.children.map((n) => n.name)).toEqual(["lib", "a.ts"]);
    expect(b.shownFiles).toBe(4);
    expect(b.shownLocal).toBe(0);
    expect(b.dirIds.sort()).toEqual(["d:src", "d:src/lib"]);
  });

  it("adds the local-only paths when asked; an ignored folder is a leaf", () => {
    const b = buildRemoteTree(tree, true, "");
    expect(b.roots.map((n) => n.name)).toEqual(["build", "src", "notes.txt", "README.md"]);
    const build = b.roots[0];
    expect(build.kind === "file" && build.folder && build.localOnly).toBe("ignored");
    expect((b.roots[1] as RemoteDir).localOnly).toBe(1);
    expect(b.shownLocal).toBe(3);
  });

  it("keeps only the paths that match every word of the query", () => {
    const b = buildRemoteTree(tree, true, "src ts lib");
    expect(b.shownFiles).toBe(2);
    expect(b.shownLocal).toBe(0);
    expect(buildRemoteTree(tree, false, "nothing").roots).toEqual([]);
  });
});

describe("small helpers", () => {
  it("matches case-insensitive words", () => {
    expect(matchesQuery("src/Main.rs", "MAIN src")).toBe(true);
    expect(matchesQuery("src/Main.rs", "lib")).toBe(false);
    expect(matchesQuery("x", "  ")).toBe(true);
  });
  it("counts", () => {
    const c = treeCounts({ files: [file("a", "modified"), file("b", "missing"), file("c")], localOnly: [{ path: "d", kind: "untracked" }] });
    expect(c).toEqual({ files: 3, modified: 1, missing: 1, added: 0, untracked: 1, ignored: 0 });
  });
  it("formats sizes", () => {
    expect(formatSize(0)).toBe("0 B");
    expect(formatSize(1023)).toBe("1023 B");
    expect(formatSize(1024)).toBe("1 KB");
    expect(formatSize(1536)).toBe("1.5 KB");
    expect(formatSize(20 * 1024)).toBe("20 KB");
    expect(formatSize(3.25 * 1024 * 1024)).toBe("3.3 MB");
  });
  it("finds binary text and Markdown files", () => {
    expect(isMarkdownPath("README.md")).toBe(true);
    expect(isMarkdownPath("docs/Guide.MARKDOWN")).toBe(true);
    expect(isMarkdownPath("a/b.mdx")).toBe(true);
    expect(isMarkdownPath("notes.md.txt")).toBe(false);
    expect(isMarkdownPath("md")).toBe(false);
    expect(looksBinary("PNG\0data")).toBe(true);
    expect(looksBinary("plain")).toBe(false);
  });
});
