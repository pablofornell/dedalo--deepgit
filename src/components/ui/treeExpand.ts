/** The pure parts of how a `Tree` row opens and closes. */

/** A copy of `expanded` with `id` open (`on`) or closed. */
export function withExpanded(expanded: ReadonlySet<string>, id: string, on: boolean): Set<string> {
  const next = new Set(expanded);
  if (on) next.add(id);
  else next.delete(id);
  return next;
}

/**
 * True when the double-click that follows two clicks on the chevron must be ignored. Each click already toggled the row, and
 * a double-click handler on the row (a toggle, or the caller's `onActivate`) would toggle a third time: one more click to
 * open, or one more to close. The chevron only ever answers to single clicks.
 */
export function isChevronEvent(target: EventTarget | null): boolean {
  const el = target as { closest?: (selector: string) => unknown } | null;
  return !!el?.closest?.(".dg-tree-chev");
}
