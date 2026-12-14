import { describe, expect, it } from "vitest";
import { createHistory, seeded } from "./history";

const COLUMNS = 48;
const histories = Array.from({ length: 60 }, (_, seed) => createHistory({ columns: COLUMNS, lanes: 5, random: seeded(seed) }));

describe("history of the start banner", () => {
  it("is the same for the same seed", () => {
    expect(createHistory({ columns: COLUMNS, lanes: 5, random: seeded(7) })).toEqual(histories[7]);
  });

  it("has a trunk through all the columns, and branches on it", () => {
    for (const [trunk, ...rest] of histories) {
      expect(trunk).toMatchObject({ lane: 0, from: null, start: 0, end: COLUMNS - 1 });
      expect(rest.filter((b) => b.lane === 1).length).toBeGreaterThan(2);
    }
  });

  it("starts and merges each branch at a commit of the branch below it", () => {
    for (const history of histories) {
      for (const b of history) {
        if (b.from === null) continue;
        const has = (column: number) => history.some((p) => p.lane === b.from && p.commits.includes(column));
        expect(has(b.start)).toBe(true);
        if (b.merged) expect(has(b.end)).toBe(true);
        else expect(b.end).toBe(COLUMNS - 1);
      }
    }
  });

  it("keeps the commits of a branch on its own straight part, in order", () => {
    for (const history of histories) {
      for (const b of history) {
        const [first, last] = b.from === null ? [b.start, b.end] : [b.start + 1, b.merged ? b.end - 1 : b.end];
        expect(b.commits[0]).toBe(first);
        expect(b.commits.at(-1)).toBe(last);
        expect(b.commits).toEqual([...new Set(b.commits)].sort((p, q) => p - q));
      }
    }
  });

  it("never puts two branches of one lane in the same columns", () => {
    for (const history of histories) {
      for (let lane = 1; lane < 5; lane++) {
        const row = history.filter((b) => b.lane === lane).sort((a, b) => a.start - b.start);
        row.slice(1).forEach((b, i) => expect(b.start).toBeGreaterThan(row[i].end));
      }
    }
  });
});
