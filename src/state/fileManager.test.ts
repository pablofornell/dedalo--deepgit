import { describe, expect, it } from "vitest";
import { fileManagerName, folderToOpen, openInLabel } from "./fileManager";

describe("fileManager", () => {
  it("names the file manager of the system", () => {
    expect(fileManagerName("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")).toBe("Explorer");
    expect(fileManagerName("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15")).toBe("Finder");
    expect(fileManagerName("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15")).toBe("file manager");
    expect(openInLabel("Finder")).toBe("Open in Finder");
    expect(openInLabel("file manager")).toBe("Open in file manager");
  });

  it("opens the focused repository, else the project folder", () => {
    const repo = { id: "r", name: "api", path: "/w/p/api" };
    const project = { id: "p", name: "p", path: "/w/p", repos: [] };
    expect(folderToOpen(repo, project)).toEqual({ name: "api", path: "/w/p/api" });
    expect(folderToOpen(undefined, project)).toEqual({ name: "p", path: "/w/p" });
    expect(folderToOpen(undefined, undefined)).toBeNull();
  });
});
