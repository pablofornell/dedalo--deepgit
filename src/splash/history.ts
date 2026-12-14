/**
 * The history that the start banner draws (`splash.html`): a commit graph that lies on its side, with time from left to
 * right. It is not the history of a real repository. It keeps the rules of one: a branch starts at a commit of another
 * branch, has commits of its own, and ends in a merge or at its tip.
 *
 * No drawing here: positions are in columns (time) and lanes (0 = the trunk, then 1, 2, ... upwards).
 */

/** One branch: it leaves lane `from` at column `start`, and has its first commit one column later. */
export interface Branch {
  lane: number;
  /** The lane it starts from and goes back to. The trunk has none. */
  from: number | null;
  start: number;
  /** Column of the merge commit on `from`, or of the last commit when the branch is open. */
  end: number;
  merged: boolean;
  /** Columns with a commit, in order. */
  commits: number[];
}

export interface HistoryOptions {
  columns: number;
  lanes: number;
  random: () => number;
}

/** Small seeded generator (mulberry32): the same seed gives the same history. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Makes a history. The first branch is the trunk: it goes through all the columns. */
export function createHistory({ columns, lanes, random }: HistoryOptions): Branch[] {
  const last = columns - 1;
  const trunk: Branch = { lane: 0, from: null, start: 0, end: last, merged: false, commits: [] };
  const branches: Branch[] = [trunk];
  addCommit(trunk, 0);
  addCommit(trunk, last);
  let lower: Branch[] = [trunk];

  for (let lane = 1; lane < lanes; lane++) {
    const made: Branch[] = [];
    // The branches of a lane come from the branches of the lane below, one after the other, so no line crosses a line.
    for (const parent of lower) {
      const first = parent.from === null ? 0 : parent.start + 1;
      // A merge commit must be on the parent itself, before the parent goes back down.
      const limit = parent.merged ? parent.end - 1 : parent.end;
      let at = first + (random() < 0.3 ? 1 : 0);
      while (limit - at >= 2) {
        const room = limit - at;
        const length = Math.min(room, (lane === 1 ? 6 : 3) + Math.floor(random() * 6));
        const end = at + length;
        // A branch that reaches the end of the picture is still open: work in progress.
        const merged = length >= 3 && end < last;
        if (merged || end === last) {
          const branch: Branch = { lane, from: parent.lane, start: at, end, merged, commits: [] };
          const stop = merged ? end - 1 : end;
          for (let c = at + 1; c <= stop; c++) {
            if (c === at + 1 || c === stop || random() < 0.45) branch.commits.push(c);
          }
          addCommit(parent, at);
          if (merged) addCommit(parent, end);
          made.push(branch);
        }
        at = end + 1 + (random() < 0.3 ? 1 : 0);
      }
    }
    branches.push(...made);
    lower = made;
  }
  return branches;
}

function addCommit(branch: Branch, column: number): void {
  if (branch.commits.includes(column)) return;
  branch.commits.push(column);
  branch.commits.sort((a, b) => a - b);
}
