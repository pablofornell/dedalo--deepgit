/**
 * How the filter bar adapts to the width of the log column. The bar tries the roomiest layout first and takes the first
 * step that fits:
 *
 *   step 0   full: labelled chips (the normal look)
 *   step 1   compact: chips are an icon (an accent dot says "on"), the search field loses its key hint
 *   step 2+  compact, and the lowest-priority filters move into the "More filters" menu, one more each step
 *
 * Pure (no DOM): `FilterBar.tsx` measures, this file decides which filters are folded at a step.
 */
export type FilterId = "repos" | "branch" | "author" | "date" | "path";

/** Filters leave the bar in this order (Path first), so Branch and Author are the last to go. */
export const FOLD_ORDER: readonly FilterId[] = ["path", "date", "repos", "author", "branch"];

const foldable = (present: readonly FilterId[]): FilterId[] => FOLD_ORDER.filter((id) => present.includes(id));

/** The last step: every present filter is in the menu. */
export function lastStep(present: readonly FilterId[]): number {
  return 1 + foldable(present).length;
}

/** The filters that live in the "More filters" menu at `step`. */
export function foldedAt(step: number, present: readonly FilterId[]): FilterId[] {
  return step < 2 ? [] : foldable(present).slice(0, step - 1);
}

/** First step in `0..last` for which `overflows(step)` is false; `last` when none fits (the search field is shrunk then). */
export function chooseStep(last: number, overflows: (step: number) => boolean): number {
  for (let s = 0; s < last; s++) if (!overflows(s)) return s;
  return last;
}
