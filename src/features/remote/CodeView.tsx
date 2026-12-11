/**
 * The read-only code view of the Remote files dialog: one CodeMirror editor for the text of the selected file. It is
 * built with the setup of the quick editor (`codeEditor.ts`), so Ctrl+F, Ctrl+H, F3, Alt+C / W / R and the rest of the find
 * widget work in it; the replace controls are disabled. The view is created once the text is there and destroyed with the
 * component; a new text (another file) replaces the state of the same view.
 *
 * A `target` (a result of the project search) selects a match in a line and scrolls to it, and puts the query into the
 * find widget. It is applied once, when the text of that file is shown.
 */
import { type JSX, createEffect, on, onCleanup, onMount } from "solid-js";
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { isFindOpen, openFind, showQuery } from "../quickedit/find/panel";
import { createReadState, selectionText } from "./codeEditor";
import type { SearchOptions } from "./search";

/** A place to show in the file: a line and, when known, the columns of the match. */
export interface RevealTarget {
  /** Identifies the request: the same target is applied once. */
  seq: number;
  path: string;
  /** 1-based. */
  line: number;
  /** Columns in the line (start, end), or null for the whole line. */
  columns: { start: number; end: number } | null;
  /** The query that found it: the find widget gets it. */
  query: SearchOptions;
  /** Put the keyboard focus in the editor (Enter on a result), else it stays where it is. */
  focus: boolean;
}

export interface CodeApi {
  /** Opens the find widget (and its replace row) and focuses it. */
  openFind(replace: boolean): void;
  /** The selection when it is a single line to search for, else null. */
  selection(): string | null;
  focus(): void;
}

export interface CodeViewProps {
  text: string;
  path: string;
  target: RevealTarget | null;
  /** Open the find widget (with the last query) as soon as the text is shown: it was open for the previous file. */
  reopenFind: boolean;
  /** The view goes away; the widget was open or not. */
  onFindState: (open: boolean) => void;
  onApplied: (seq: number) => void;
  apiRef: (api: CodeApi | null) => void;
}

export function CodeView(props: CodeViewProps): JSX.Element {
  let host: HTMLDivElement | undefined;
  let view: EditorView | undefined;

  const apply = (): void => {
    const t = props.target;
    if (!view || !t || t.path !== props.path) return;
    const doc = view.state.doc;
    const ln = doc.line(Math.min(Math.max(1, t.line), doc.lines));
    const from = t.columns ? Math.min(ln.from + t.columns.start, ln.to) : ln.from;
    const to = t.columns ? Math.min(ln.from + t.columns.end, ln.to) : ln.from;
    showQuery(view, { search: t.query.pattern, caseSensitive: t.query.caseSensitive, wholeWord: t.query.wholeWord, regexp: t.query.regex });
    view.dispatch({
      selection: EditorSelection.single(from, to),
      effects: EditorView.scrollIntoView(from, { y: "center" }),
      userEvent: "select.search",
    });
    if (t.focus) view.focus();
    props.onApplied(t.seq);
  };

  onMount(() => {
    const v = new EditorView({ parent: host, state: createReadState(props.text, props.path) });
    view = v;
    props.apiRef({
      openFind: (replace) => openFind(v, replace),
      selection: () => selectionText(v.state),
      focus: () => v.focus(),
    });
    if (props.reopenFind) showQuery(v, {});
    apply();
    onCleanup(() => {
      props.onFindState(isFindOpen(v));
      props.apiRef(null);
      v.destroy();
      view = undefined;
    });
  });

  // another file, or the same one read again: the same view gets a new state; the widget stays open when it was
  createEffect(
    on(
      () => [props.text, props.path] as const,
      ([text, path], prev) => {
        if (!view || !prev) return;
        const open = isFindOpen(view);
        view.setState(createReadState(text, path));
        if (open) showQuery(view, {});
        apply();
      },
    ),
  );

  createEffect(on(() => props.target, () => apply(), { defer: true }));

  return <div class="dg-remote-editor" ref={host} />;
}
