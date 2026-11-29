// @vitest-environment node
// A click on a folder row moves the focus into the folder; the sidebar must not "reveal" it (that re-opened the folder).
import { describe, expect, it } from "vitest";
import { shouldRevealFocus } from "./revealFocus";

describe("shouldRevealFocus", () => {
  it("reveals a repo focused from elsewhere when its row is not selected", () => {
    expect(shouldRevealFocus(null, "r1", false)).toBe(true);
    expect(shouldRevealFocus("repo:r2", "r1", false)).toBe(true);
    expect(shouldRevealFocus("dir:apps", "r1", false)).toBe(true);
  });

  it("leaves a selected row of that repo alone", () => {
    expect(shouldRevealFocus("repo:r1", "r1", false)).toBe(false);
    expect(shouldRevealFocus("b:r1:main", "r1", false)).toBe(false);
  });

  it("does nothing when the sidebar moved the focus itself (a click on a folder row)", () => {
    expect(shouldRevealFocus("dir:apps", "r1", true)).toBe(false);
    expect(shouldRevealFocus(null, "r1", true)).toBe(false);
  });
});
