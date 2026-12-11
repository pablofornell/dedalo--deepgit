// @vitest-environment node
import { describe, expect, it } from "vitest";
import { type FilterId, chooseStep, foldedAt, lastStep } from "./filterFit";

const ALL: FilterId[] = ["repos", "branch", "author", "date", "path"];
const SINGLE: FilterId[] = ["branch", "author", "date", "path"];

describe("foldedAt", () => {
  it("keeps every filter in the bar at the full and compact steps", () => {
    expect(foldedAt(0, ALL)).toEqual([]);
    expect(foldedAt(1, ALL)).toEqual([]);
  });
  it("folds Path, Date, Repos, Author, Branch in that order", () => {
    expect(foldedAt(2, ALL)).toEqual(["path"]);
    expect(foldedAt(3, ALL)).toEqual(["path", "date"]);
    expect(foldedAt(4, ALL)).toEqual(["path", "date", "repos"]);
    expect(foldedAt(5, ALL)).toEqual(["path", "date", "repos", "author"]);
    expect(foldedAt(6, ALL)).toEqual(["path", "date", "repos", "author", "branch"]);
  });
  it("skips the Repos chip of a one-repository project", () => {
    expect(foldedAt(4, SINGLE)).toEqual(["path", "date", "author"]);
    expect(lastStep(SINGLE)).toBe(5);
    expect(lastStep(ALL)).toBe(6);
  });
});

describe("chooseStep", () => {
  it("takes the roomiest step that fits", () => {
    expect(chooseStep(6, () => false)).toBe(0);
    expect(chooseStep(6, (s) => s < 3)).toBe(3);
  });
  it("falls back to the last step when nothing fits", () => {
    expect(chooseStep(6, () => true)).toBe(6);
  });
});
