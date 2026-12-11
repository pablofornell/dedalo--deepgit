/**
 * When a press in the empty title bar starts the OS window drag. Pure rules (no DOM); `dragRegion` in
 * `WindowControls.tsx` uses them.
 *
 * The drag must not start on the press. Once the window manager has the pointer for a move, the page never gets the
 * release, and a plain click in the empty bar (or a near miss next to a button) leaves the press half done: the next
 * click, often on Pull, Push or the project switcher, is lost or goes to the bar. So the drag starts only after the
 * pointer has really moved with the button held.
 */

export interface Point {
  x: number;
  y: number;
}

/** Pointer travel in px that turns a press into a window drag. */
export const DRAG_START_DISTANCE = 4;

/** True when the pointer went far enough from where the press began to start the window drag. */
export function dragShouldStart(from: Point, to: Point, distance = DRAG_START_DISTANCE): boolean {
  return Math.hypot(to.x - from.x, to.y - from.y) >= distance;
}

/** True when a press is the kind that may start a drag: the left button, a single click, on the empty bar itself. */
export function pressCanDrag(e: { button: number; detail: number; target: unknown; currentTarget: unknown }): boolean {
  return e.button === 0 && e.detail <= 1 && e.target === e.currentTarget;
}
