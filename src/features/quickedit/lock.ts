/** The read-only switch of the quick editor: the text is locked while a save or a commit runs. Pure CodeMirror, no UI. */
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

const lock = new Compartment();

/** The extension that holds the switch. Add it to the state of the editor. */
export function lockExtension(): Extension {
  return lock.of(EditorState.readOnly.of(false));
}

/** Makes the editor read-only (or editable again). The text stays selectable and the find widget still searches. */
export function setReadOnly(view: EditorView, on: boolean): void {
  if (view.state.readOnly !== on) view.dispatch({ effects: lock.reconfigure(EditorState.readOnly.of(on)) });
}
