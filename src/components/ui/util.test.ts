// @vitest-environment node
import { describe, expect, it } from "vitest";
import { breakAfterSeparators, hostIsWindows, joinRepoPath, osPath } from "./util";

describe("joinRepoPath", () => {
  it("joins a POSIX folder with a slash", () => {
    expect(joinRepoPath("/home/me/app", "src/a.ts")).toBe("/home/me/app/src/a.ts");
    expect(joinRepoPath("/home/me/app/", "a.ts")).toBe("/home/me/app/a.ts");
  });

  it("uses backslashes all the way for a Windows folder", () => {
    expect(joinRepoPath("C:\\Users\\me\\app", "src/deep/a.ts")).toBe("C:\\Users\\me\\app\\src\\deep\\a.ts");
    expect(joinRepoPath("C:\\Users\\me\\app\\", "a.ts")).toBe("C:\\Users\\me\\app\\a.ts");
    expect(joinRepoPath("C:\\", "a.ts")).toBe("C:\\a.ts");
  });

  it("keeps slashes for a folder that already has them, even with a drive letter", () => {
    expect(joinRepoPath("C:/Users/me/app", "src/a.ts")).toBe("C:/Users/me/app/src/a.ts");
  });

  it("keeps a backslash that is part of a POSIX file name", () => {
    expect(joinRepoPath("/srv/app", "we\\ird.txt")).toBe("/srv/app/we\\ird.txt");
  });

  it("joins a file of the root folder", () => {
    expect(joinRepoPath("/", "a.ts")).toBe("/a.ts");
  });
});

describe("breakAfterSeparators", () => {
  it("adds a break opportunity after each slash and backslash of a path", () => {
    expect(breakAfterSeparators("target/classes/A.class")).toBe("target/\u200Bclasses/\u200BA.class");
    expect(breakAfterSeparators("C:\\work\\a.txt")).toBe("C:\\\u200Bwork\\\u200Ba.txt");
  });

  it("leaves text without separators, a trailing slash and spaced slashes as they are", () => {
    expect(breakAfterSeparators("Stage all")).toBe("Stage all");
    expect(breakAfterSeparators("docs/")).toBe("docs/");
    expect(breakAfterSeparators("a / b")).toBe("a / b");
  });
});

describe("osPath", () => {
  it("writes backslashes on Windows, for relative and absolute paths", () => {
    expect(osPath("src/features/a.ts", true)).toBe("src\\features\\a.ts");
    expect(osPath("C:/work/repo/src/a.ts", true)).toBe("C:\\work\\repo\\src\\a.ts");
    expect(osPath("C:\\work\\repo", true)).toBe("C:\\work\\repo");
  });
  it("keeps the path as it is on Linux and macOS", () => {
    expect(osPath("src/features/a.ts", false)).toBe("src/features/a.ts");
    expect(osPath("/home/me/odd\\name", false)).toBe("/home/me/odd\\name");
  });
  it("tells Windows by the user agent", () => {
    expect(hostIsWindows("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/120")).toBe(true);
    expect(hostIsWindows("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15")).toBe(false);
  });
});
