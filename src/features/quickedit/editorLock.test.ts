import { EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { lockExtension, setReadOnly } from "./lock";

/** The part of an `EditorView` that `setReadOnly` uses, on a plain state (no DOM). */
function fakeView(state: EditorState): { view: EditorView; state: () => EditorState } {
  const box = { state };
  const view = {
    get state() {
      return box.state;
    },
    dispatch(spec: TransactionSpec) {
      box.state = box.state.update(spec).state;
    },
  };
  return { view: view as unknown as EditorView, state: () => box.state };
}

describe("setReadOnly", () => {
  it("locks the text while a save or a commit runs and unlocks it after", () => {
    const { view, state } = fakeView(EditorState.create({ doc: "port=1\n", extensions: [lockExtension()] }));
    expect(state().readOnly).toBe(false);
    setReadOnly(view, true);
    expect(state().readOnly).toBe(true);
    // a typed change is refused by the read-only facet of the view; the state keeps the flag for it
    setReadOnly(view, true);
    expect(state().readOnly).toBe(true);
    setReadOnly(view, false);
    expect(state().readOnly).toBe(false);
  });
});
