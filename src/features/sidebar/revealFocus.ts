/**
 * When the focused repo changes, the sidebar selects that repo's row and opens the rows above it, so a repo picked in the
 * log (or the status bar) is visible. This is the decision, pure.
 *
 * It must not run when the sidebar itself moved the focus: a click on a folder row focuses the first repo below it, and
 * "reveal" would then open the folder the user just clicked (and move the selection off it). That made a click open a
 * collapsed folder, and a second click on the row could not close it again.
 */
export function shouldRevealFocus(selectedId: string | null, repoId: string, movedBySidebar: boolean): boolean {
  if (movedBySidebar) return false;
  // a row of that repo is selected already (the repo, a branch, a tag...): nothing to do
  return !selectedId || !selectedId.includes(repoId);
}
