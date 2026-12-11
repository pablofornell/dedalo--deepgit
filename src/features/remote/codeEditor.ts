/**
 * CodeMirror 6 state of the read-only code view of the Remote files dialog (the same setup as the quick editor, without
 * the editing parts): line numbers, active line, selection, the syntax colours of `features/diff/syntax.ts` through
 * `syntaxPlugin`, and the find widget of the quick editor (`quickedit/find`) with its replace controls disabled.
 * No Solid in this file.
 */
import { defaultKeymap } from "@codemirror/commands";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import { EditorView, drawSelection, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view";
import { editorLanguageFor } from "../diff/syntax";
import { syntaxPlugin } from "../merge/editor";
import { findExtension, findKeymap } from "../quickedit/find/panel";

/** The tooltip of the replace controls: why they are disabled. */
export const READ_ONLY_TIP = "The files of a branch are read-only here. Use \"Open local file\" to edit the working copy.";

/** The state for the text `doc` of the file `path`. The text cannot change, the cursor and the selection can. */
export function createReadState(doc: string, path: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      EditorState.readOnly.of(true),
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightActiveLine(),
      drawSelection(),
      findExtension({ readOnlyReason: READ_ONLY_TIP }),
      highlightSelectionMatches(),
      keymap.of([...findKeymap, ...searchKeymap.filter((k) => !["Mod-f", "F3", "Mod-g", "Escape"].includes(k.key ?? "")), ...defaultKeymap]),
      syntaxPlugin(editorLanguageFor(path)),
      EditorView.contentAttributes.of({ spellcheck: "false", autocorrect: "off", autocapitalize: "off", "aria-label": `Content of ${path}`, "aria-readonly": "true" }),
    ],
  });
}

/** The main selection when it is one non-empty line of at most 1000 characters: the text a search starts from. */
export function selectionText(state: EditorState): string | null {
  const { from, to, empty } = state.selection.main;
  if (empty || to - from > 1000) return null;
  const text = state.sliceDoc(from, to);
  return /[\r\n]/.test(text) ? null : text;
}
