import { describe, expect, it } from "vitest";
import { commitBlocker, isStaleVersion, languageLabel, lineEndLabel, lineSeparatorOf, pushBlocker } from "./model";

describe("lineSeparatorOf", () => {
  it("is CRLF only when the content has a CRLF", () => {
    expect(lineSeparatorOf("a\r\nb")).toBe("\r\n");
    expect(lineSeparatorOf("a\nb")).toBe("\n");
    expect(lineSeparatorOf("a\rb")).toBe("\n");
    expect(lineSeparatorOf("")).toBe("\n");
  });

  it("names the separator for the footer", () => {
    expect(lineEndLabel("a\r\nb")).toBe("CRLF");
    expect(lineEndLabel("a\nb")).toBe("LF");
  });
});

describe("isStaleVersion", () => {
  it("recognises the changed-on-disk message", () => {
    expect(isStaleVersion("The file changed on disk. Reload it before you save.")).toBe(true);
    expect(isStaleVersion("Permission denied")).toBe(false);
  });
});

describe("languageLabel", () => {
  it("names the language of the syntax colours", () => {
    expect(languageLabel("README.md")).toBe("Markdown");
    expect(languageLabel("config/site.toml")).toBe("TOML");
    expect(languageLabel("src/app.tsx")).toBe("TypeScript / JavaScript");
    expect(languageLabel("Dockerfile")).toBe("Dockerfile");
  });

  it("falls back to plain text", () => {
    expect(languageLabel(".gitignore")).toBe("Ignore / attributes");
    expect(languageLabel("notes.txt")).toBe("Plain text");
  });

  it("names config and build files", () => {
    expect(languageLabel("src/main/resources/application.properties")).toBe("Properties");
    expect(languageLabel(".env")).toBe("Environment file");
    expect(languageLabel("pom.xml")).toBe("XML");
    expect(languageLabel("Makefile")).toBe("Makefile");
    expect(languageLabel("build.gradle")).toBe("Groovy / Gradle");
  });
});

describe("commitBlocker", () => {
  const ok = { message: "Change the port", busy: false, dirty: true, changedInGit: false, conflicts: 0, repoState: "clean", branch: "main" };

  it("lets a message and a change through", () => {
    expect(commitBlocker(ok)).toBeNull();
    expect(commitBlocker({ ...ok, dirty: false, changedInGit: true })).toBeNull();
    expect(commitBlocker({ ...ok, repoState: undefined })).toBeNull();
  });

  it("names the first thing that is missing", () => {
    expect(commitBlocker({ ...ok, busy: true })).toMatch(/running/);
    expect(commitBlocker({ ...ok, repoState: "merging" })).toMatch(/in progress/);
    expect(commitBlocker({ ...ok, conflicts: 2 })).toMatch(/conflict/);
    expect(commitBlocker({ ...ok, message: "   " })).toMatch(/message/);
    expect(commitBlocker({ ...ok, dirty: false })).toMatch(/no changes/);
  });
});

describe("pushBlocker", () => {
  it("only a detached HEAD cannot push", () => {
    expect(pushBlocker({ branch: null })).toMatch(/detached/);
    expect(pushBlocker({ branch: "main" })).toBeNull();
    expect(pushBlocker({ branch: undefined })).toBeNull();
  });
});
