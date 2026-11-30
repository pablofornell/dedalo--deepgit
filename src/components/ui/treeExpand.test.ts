// @vitest-environment node
// One click on a chevron opens a row and the next click closes it, however fast the two clicks come.
import { describe, expect, it } from "vitest";
import { isChevronEvent, withExpanded } from "./treeExpand";

describe("withExpanded", () => {
  it("opens and closes without touching the input, and open then close gives back the start", () => {
    const start: ReadonlySet<string> = new Set(["a"]);
    const open = withExpanded(start, "b", true);
    expect([...open].sort()).toEqual(["a", "b"]);
    expect([...start]).toEqual(["a"]);
    expect([...withExpanded(open, "b", false)]).toEqual(["a"]);
  });

  it("is idempotent", () => {
    expect([...withExpanded(new Set(["a"]), "a", true)]).toEqual(["a"]);
    expect([...withExpanded(new Set(["a"]), "z", false)]).toEqual(["a"]);
  });
});

describe("isChevronEvent", () => {
  const target = (inChevron: boolean) => ({ closest: (sel: string) => (sel === ".dg-tree-chev" && inChevron ? {} : null) }) as unknown as EventTarget;

  it("ignores the double-click that ends two clicks on the chevron", () => {
    expect(isChevronEvent(target(true))).toBe(true);
  });

  it("lets a double-click on the rest of the row through", () => {
    expect(isChevronEvent(target(false))).toBe(false);
    expect(isChevronEvent(null)).toBe(false);
  });
});
