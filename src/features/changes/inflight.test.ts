// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createInflightGuard } from "./inflight";

describe("inflight guard", () => {
  it("lets a path through once while it is claimed", () => {
    const g = createInflightGuard();
    expect(g.claim("stage", "r1", ["a", "b"])).toEqual(["a", "b"]);
    expect(g.claim("stage", "r1", ["a", "b"])).toEqual([]);
    expect(g.claim("stage", "r1", ["b", "c"])).toEqual(["c"]);
  });
  it("lets the path through again after release", () => {
    const g = createInflightGuard();
    g.claim("stage", "r1", ["a"]);
    g.release("stage", "r1", ["a"]);
    expect(g.claim("stage", "r1", ["a"])).toEqual(["a"]);
  });
  it("keeps repos apart", () => {
    const g = createInflightGuard();
    g.claim("stage", "r1", ["a"]);
    expect(g.claim("stage", "r2", ["a"])).toEqual(["a"]);
  });
  it("keeps operations apart: an unstage runs while the stage of the same path does", () => {
    const g = createInflightGuard();
    g.claim("stage", "r1", ["a"]);
    expect(g.claim("unstage", "r1", ["a"])).toEqual(["a"]);
    expect(g.claim("stage", "r1", ["a"])).toEqual([]);
  });
  it("drops duplicates inside one call", () => {
    expect(createInflightGuard().claim("stage", "r1", ["a", "a"])).toEqual(["a"]);
  });
});
