import { type JSX } from "solid-js";
import { closeWindow, minimizeWindow, startDraggingWindow, toggleMaximizeWindow } from "../../api/window";
import { Icon } from "./Icon";
import { dragShouldStart, pressCanDrag } from "./windowDrag";

/**
 * Spread on the empty parts of the title bar so the window can be dragged and a double-click maximizes it:
 *
 *   <div class="my-titlebar" {...dragRegion}>…</div>
 *
 * Only the element that was pressed counts, not its children. The drag starts when the pointer moves with the button
 * held, never on the press itself (see `windowDrag.ts`): `data-tauri-drag-region` starts it on the press, and a plain
 * click in the bar then made the next click on a title bar button get lost.
 */
export const dragRegion = {
  onMouseDown: (e: MouseEvent) => {
    if (!pressCanDrag(e)) return;
    e.preventDefault(); // no text cursor or selection while dragging
    const from = { x: e.clientX, y: e.clientY };
    const stop = () => {
      window.removeEventListener("mousemove", move, true);
      window.removeEventListener("mouseup", stop, true);
      window.removeEventListener("blur", stop);
    };
    const move = (m: MouseEvent) => {
      if (m.buttons === 0) return stop(); // the release was missed
      if (!dragShouldStart(from, { x: m.clientX, y: m.clientY })) return;
      stop();
      void startDraggingWindow();
    };
    window.addEventListener("mousemove", move, true);
    window.addEventListener("mouseup", stop, true);
    window.addEventListener("blur", stop);
  },
  onDblClick: (e: MouseEvent) => {
    if (e.target === e.currentTarget) void toggleMaximizeWindow();
  },
} as const;

/** The three window buttons (minimize, maximize, close), 46 x 40 px each, at the right of the title bar. No-ops in a browser. */
export function WindowControls(): JSX.Element {
  return (
    <div class="dg-wc-group">
      <button type="button" class="dg-wc" aria-label="Minimize" title="Minimize" onClick={() => void minimizeWindow()}>
        <Icon name="minimize" />
      </button>
      <button type="button" class="dg-wc" aria-label="Maximize" title="Maximize" onClick={() => void toggleMaximizeWindow()}>
        <Icon name="maximize" />
      </button>
      <button type="button" class="dg-wc dg-wc-close" aria-label="Close" title="Close" onClick={() => void closeWindow()}>
        <Icon name="close" />
      </button>
    </div>
  );
}
