// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { FileHistoryEntry } from "../../api/types";
import { countLabel, diffOldPath, filterFiles, originNote, pathNote, typedPathOption } from "./model";

const FILES = ["README.md", "src/app/main.ts", "src/lib/mainframe.ts", "src/lib/util.ts", "docs/readme-extra.md", "src/main.rs"];

describe("filterFiles", () => {
  it("lists everything, up to the limit, for an empty query", () => {
    expect(filterFiles(FILES, "")).toEqual(FILES);
    expect(filterFiles(FILES, "  ", 2)).toEqual(["README.md", "src/app/main.ts"]);
  });

  it("matches every word anywhere in the path, ignoring case", () => {
    expect(filterFiles(FILES, "SRC main")).toEqual(["src/main.rs", "src/app/main.ts", "src/lib/mainframe.ts"]);
    expect(filterFiles(FILES, "lib util")).toEqual(["src/lib/util.ts"]);
    expect(filterFiles(FILES, "nothing")).toEqual([]);
  });

  it("puts names that start with the query first, then names that contain it", () => {
    expect(filterFiles(FILES, "readme")).toEqual(["README.md", "docs/readme-extra.md"]);
    expect(filterFiles(["a/xmain.ts", "b/main.ts"], "main")).toEqual(["b/main.ts", "a/xmain.ts"]);
  });
});

describe("typedPathOption", () => {
  it("offers a path that is not in the list", () => {
    expect(typedPathOption(FILES, "old/removed.txt")).toBe("old/removed.txt");
    expect(typedPathOption(FILES, ".\\old\\removed.txt")).toBe("old/removed.txt");
  });

  it("offers nothing for a listed file, an empty query or a path outside the repo", () => {
    expect(typedPathOption(FILES, "README.md")).toBeNull();
    expect(typedPathOption(FILES, "  ")).toBeNull();
    expect(typedPathOption(FILES, "../x")).toBeNull();
    expect(typedPathOption(FILES, "/etc/passwd")).toBeNull();
  });
});

describe("pathNote", () => {
  const base: FileHistoryEntry = {
    oid: "a".repeat(40), shortOid: "aaaaaaa", authorName: "A", authorEmail: "a@x", authorTime: 0, subject: "s",
    status: "modified", path: "lib/new.ts", oldPath: null,
  };
  it("says nothing while the name is the current one", () => {
    expect(pathNote(base, "lib/new.ts")).toBeNull();
  });
  it("names the old path of a rename and the name the file had before it", () => {
    expect(pathNote({ ...base, status: "renamed", oldPath: "src/old.ts" }, "lib/new.ts")).toBe("renamed from src/old.ts");
    expect(pathNote({ ...base, path: "src/old.ts" }, "lib/new.ts")).toBe("as src/old.ts");
  });
});

describe("copies", () => {
  const entry: FileHistoryEntry = {
    oid: "a".repeat(40), shortOid: "aaaaaaa", authorName: "A", authorEmail: "a@x", authorTime: 0, subject: "s",
    status: "copied", path: "lib/copy.ts", oldPath: "src/orig.ts",
  };
  it("says copied from, and diffs the copy as an added file", () => {
    expect(pathNote(entry, "lib/copy.ts")).toBe("copied from src/orig.ts");
    expect(originNote(entry)).toBe("copied from src/orig.ts");
    expect(diffOldPath(entry)).toBeUndefined();
  });
  it("keeps the old path of a rename for the diff", () => {
    const renamed = { ...entry, status: "renamed" as const };
    expect(originNote(renamed)).toBe("renamed from src/orig.ts");
    expect(diffOldPath(renamed)).toBe("src/orig.ts");
    expect(originNote({ ...entry, oldPath: null })).toBeNull();
  });
});

describe("countLabel", () => {
  it("counts commits and marks a list that has more", () => {
    expect(countLabel(1, false)).toBe("1 commit");
    expect(countLabel(12, false)).toBe("12 commits");
    expect(countLabel(200, true)).toBe("200+ commits");
  });
});
