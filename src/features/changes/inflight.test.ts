// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createInflightGuard } from "./inflight";

describe("inflight guard", () => {
  it("lets a path through once while it is claimed", () => {
    const g = createInflightGuard();
    expect(g.claim("r1", ["a", "b"])).toEqual(["a", "b"]);
    expect(g.claim("r1", ["a", "b"])).toEqual([]);
    expect(g.claim("r1", ["b", "c"])).toEqual(["c"]);
  });
  it("lets the path through again after release", () => {
    const g = createInflightGuard();
    g.claim("r1", ["a"]);
    g.release("r1", ["a"]);
    expect(g.claim("r1", ["a"])).toEqual(["a"]);
  });
  it("keeps repos apart", () => {
    const g = createInflightGuard();
    g.claim("r1", ["a"]);
    expect(g.claim("r2", ["a"])).toEqual(["a"]);
  });
  it("drops duplicates inside one call", () => {
    expect(createInflightGuard().claim("r1", ["a", "a"])).toEqual(["a"]);
  });
});
