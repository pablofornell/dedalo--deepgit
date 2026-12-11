import { describe, expect, it } from "vitest";
import { DRAG_START_DISTANCE, dragShouldStart, pressCanDrag } from "./windowDrag";

describe("dragShouldStart", () => {
  const from = { x: 100, y: 20 };

  it("does not start while the pointer stays put or jitters", () => {
    expect(dragShouldStart(from, from)).toBe(false);
    expect(dragShouldStart(from, { x: 101, y: 21 })).toBe(false);
    expect(dragShouldStart(from, { x: 100 + DRAG_START_DISTANCE - 1, y: 20 })).toBe(false);
  });

  it("starts at the distance, in any direction", () => {
    expect(dragShouldStart(from, { x: 100 + DRAG_START_DISTANCE, y: 20 })).toBe(true);
    expect(dragShouldStart(from, { x: 100, y: 20 - DRAG_START_DISTANCE })).toBe(true);
    expect(dragShouldStart(from, { x: 103, y: 23 })).toBe(true);
  });

  it("takes the distance as a parameter", () => {
    expect(dragShouldStart(from, { x: 110, y: 20 }, 20)).toBe(false);
    expect(dragShouldStart(from, { x: 120, y: 20 }, 20)).toBe(true);
  });
});

describe("pressCanDrag", () => {
  const bar = {};
  const child = {};

  it("accepts a single left press on the bar itself", () => {
    expect(pressCanDrag({ button: 0, detail: 1, target: bar, currentTarget: bar })).toBe(true);
  });

  it("refuses presses on a child (a button, the logo), other buttons and double clicks", () => {
    expect(pressCanDrag({ button: 0, detail: 1, target: child, currentTarget: bar })).toBe(false);
    expect(pressCanDrag({ button: 2, detail: 1, target: bar, currentTarget: bar })).toBe(false);
    expect(pressCanDrag({ button: 0, detail: 2, target: bar, currentTarget: bar })).toBe(false);
  });
});
