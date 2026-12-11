/**
 * The find and replace widget of the quick editor. It floats at the top right of the editor, over the text.
 *
 * `@codemirror/search` keeps the query, finds the matches and highlights them. This module only supplies the panel
 * (`search({ createPanel })`) and the key bindings. The panel is a small Solid component rendered into the panel DOM.
 * The query and the three options stay for the session, for all tabs: `session` holds them, and a new panel starts from it.
 *
 * Two kinds of read-only. While the quick editor saves, the view is locked for a moment (`EditorState.readOnly`): the replace
 * row simply goes away. An editor whose text can never change (the Remote files dialog) passes `findExtension({ readOnlyReason })`:
 * the replace toggle, row and buttons stay, disabled, with the reason as their tooltip, like a read-only editor of VS Code.
 */
import {
  SearchQuery, closeSearchPanel, findNext, findPrevious, getSearchQuery, openSearchPanel, replaceAll, replaceNext, search, searchPanelOpen,
  setSearchQuery,
} from "@codemirror/search";
import { EditorSelection, type EditorState, type Extension } from "@codemirror/state";
import { type KeyBinding, type Panel, EditorView, type ViewUpdate, runScopeHandlers } from "@codemirror/view";
import { createMemo, createRoot, createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { Icon, IconButton, tip } from "../../../components/ui";
import {
  type FindOptions, type MatchList, NO_MATCHES, collectMatches, counterText, emptyQuery, firstMatchFrom, isErrorState, sameQuery, seedText, statsAt, withQuery,
} from "./logic";
import "./find.css";

/** The last query of the session (text, replacement and the three options). A new tab and a new panel start from it. */
let session: SearchQuery = emptyQuery();

/** In a document longer than this, counting and the incremental find wait until typing pauses. */
const LARGE_DOC = 200_000;
const SCAN_DELAY_MS = 150;
const seekTimers = new WeakMap<EditorView, ReturnType<typeof setTimeout>>();

/** Options of the widget. */
export interface FindOptionsConfig {
  /** The text of the editor can never change: the replace controls show disabled, with this text as their tooltip. */
  readOnlyReason?: string;
}

/** What the commands need from the open panel of a view. */
interface Controller {
  /** Focus and select the find input, or expand the widget and focus the replace input. */
  show(replace: boolean): void;
}
const controllers = new WeakMap<EditorView, Controller>();

/** Selects the first match from the cursor, like an incremental find. It keeps the focus where it is. */
function seekMatch(view: EditorView): void {
  if (!view.dom.isConnected || !searchPanelOpen(view.state)) return;
  const { from, to } = view.state.selection.main;
  const m = firstMatchFrom(view.state, getSearchQuery(view.state), from);
  if (!m || (m.from === from && m.to === to)) return;
  const range = EditorSelection.range(m.from, m.to);
  view.dispatch({ selection: EditorSelection.create([range]), effects: EditorView.scrollIntoView(range), userEvent: "select.search" });
}

/** Sets the query of the view and the session. `seek` selects the first match from the cursor (after a pause in a large document). */
function commitQuery(view: EditorView, spec: SearchQuery, seek: boolean): void {
  session = spec;
  if (!sameQuery(getSearchQuery(view.state), spec)) view.dispatch({ effects: setSearchQuery.of(spec) });
  if (!seek) return;
  clearTimeout(seekTimers.get(view));
  if (view.state.doc.length <= LARGE_DOC) seekMatch(view);
  else seekTimers.set(view, setTimeout(() => seekMatch(view), SCAN_DELAY_MS));
}

/**
 * Opens the widget (Ctrl+F collapsed, Ctrl+H expanded). A one-line selection becomes the text to find,
 * the session query is used otherwise. It focuses the find input, or the replace input for Ctrl+H.
 */
export function openFind(view: EditorView, replace = false): boolean {
  const seed = seedText(view.state, session.regexp);
  const spec = seed === null ? session : withQuery(session, { search: seed });
  session = spec;
  openSearchPanel(view);
  commitQuery(view, spec, false);
  controllers.get(view)?.show(replace);
  return true;
}

/**
 * Opens the widget with the given query and leaves the focus where it is (the results of a project search use it: the
 * find widget then holds what was searched). Without the widget open it opens it first.
 */
export function showQuery(view: EditorView, patch: Partial<FindOptions> & { search?: string }): void {
  const spec = withQuery(session, patch);
  session = spec;
  if (!searchPanelOpen(view.state)) openSearchPanel(view);
  commitQuery(view, spec, false);
}

/** True while the widget is open in the view. */
export function isFindOpen(view: EditorView): boolean {
  return searchPanelOpen(view.state);
}

/** Toggle command for one of the options. It opens the widget when it is closed. */
function toggleOption(key: keyof FindOptions) {
  return (view: EditorView): boolean => {
    if (!searchPanelOpen(view.state)) openFind(view);
    const spec = getSearchQuery(view.state);
    commitQuery(view, withQuery(spec, { [key]: !spec[key] }), true);
    return true;
  };
}

/**
 * F3 / Shift+F3. With the widget closed the tab may hold an older query, so the session query goes first.
 * Without a query it opens the widget instead.
 */
function stepMatch(forward: boolean): (view: EditorView) => boolean {
  return (view) => {
    if (!searchPanelOpen(view.state)) {
      if (!session.valid) return openFind(view);
      if (!sameQuery(getSearchQuery(view.state), session)) view.dispatch({ effects: setSearchQuery.of(session) });
    }
    return (forward ? findNext : findPrevious)(view);
  };
}

const SCOPE = "editor search-panel";

/** Key bindings of the widget. They replace `Mod-f`, `F3` and `Escape` of the default `searchKeymap`. */
export const findKeymap: KeyBinding[] = [
  { key: "Mod-f", run: (v) => openFind(v, false), scope: SCOPE, preventDefault: true },
  { key: "Mod-h", run: (v) => openFind(v, true), scope: SCOPE, preventDefault: true },
  { key: "F3", run: stepMatch(true), shift: stepMatch(false), scope: SCOPE, preventDefault: true },
  { key: "Mod-g", run: stepMatch(true), shift: stepMatch(false), scope: SCOPE, preventDefault: true },
  { key: "Escape", run: closeSearchPanel, scope: SCOPE },
  { key: "Alt-c", run: toggleOption("caseSensitive"), scope: SCOPE, preventDefault: true },
  { key: "Alt-w", run: toggleOption("wholeWord"), scope: SCOPE, preventDefault: true },
  { key: "Alt-r", run: toggleOption("regexp"), scope: SCOPE, preventDefault: true },
  { key: "Mod-Alt-Enter", run: replaceAll, scope: "search-panel", preventDefault: true },
];

/** The search engine of the editor, with the widget as its panel. Add `findKeymap` to the key bindings as well. */
export function findExtension(config: FindOptionsConfig = {}): Extension {
  return search({ createPanel: (view) => createFindPanel(view, config), literal: true });
}

function createFindPanel(view: EditorView, config: FindOptionsConfig): Panel {
  /** An editor that stays read-only: the replace controls are disabled, not hidden. */
  const fixed = config.readOnlyReason;
  const dom = document.createElement("div");
  dom.className = "dg-qe-find-host";

  // The signals and memos live in their own root, so the panel owns them and not the effect that was running when CodeMirror made it.
  const ui = createRoot((disposeRoot) => {
    const [spec, setSpec] = createSignal(getSearchQuery(view.state), { equals: sameQuery });
    const [stats, setStats] = createSignal(statsAt(NO_MATCHES, 0, 0));
    const [expanded, setExpanded] = createSignal(false);
    const [readOnly, setReadOnly] = createSignal(view.state.readOnly);
    const text = createMemo(() => counterText(stats()));
    const bad = createMemo(() => isErrorState(stats()));
    const hideReplace = () => fixed === undefined && readOnly();
    const canReplace = createMemo(() => !readOnly() && stats().kind === "some");
    return { disposeRoot, spec, setSpec, stats, setStats, expanded, setExpanded, readOnly, setReadOnly, text, bad, canReplace, hideReplace };
  });
  const { spec, setSpec, setStats, expanded, setExpanded, setReadOnly, text, bad, canReplace, hideReplace } = ui;

  // The matches are counted when the document or the query changes. A cursor move only looks up the current one in the list.
  // A large document is counted after a pause in the changes. A query with no text or a bad regex needs no scan.
  let list: MatchList = NO_MATCHES;
  let pending: ReturnType<typeof setTimeout> | undefined;
  const recount = (state: EditorState): void => {
    pending = undefined;
    list = collectMatches(state, getSearchQuery(state));
    const { from, to } = state.selection.main;
    setStats(statsAt(list, from, to));
  };
  const scheduleCount = (state: EditorState): void => {
    clearTimeout(pending);
    pending = undefined;
    if (state.doc.length <= LARGE_DOC || !getSearchQuery(state).valid) recount(state);
    else pending = setTimeout(() => recount(view.state), SCAN_DELAY_MS);
  };
  scheduleCount(view.state);
  let findInput!: HTMLInputElement;
  let replaceInput: HTMLInputElement | undefined;

  const setOption = (key: keyof FindOptions) => commitQuery(view, withQuery(spec(), { [key]: !spec()[key] }), true);
  const toggle = (key: keyof FindOptions, label: string, tipText: string, shortcut: string, content: string, extra = "") => (
    <button
      type="button"
      class={`dg-qe-find-opt${extra}`}
      classList={{ "is-on": spec()[key] }}
      aria-pressed={spec()[key]}
      aria-label={label}
      {...tip(tipText, shortcut)}
      onClick={() => setOption(key)}
    >
      {content}
    </button>
  );

  const controller: Controller = {
    show(replace) {
      if (replace && !hideReplace()) {
        setExpanded(true);
        // a disabled field cannot take the focus: the find field does
        if (fixed === undefined) {
          replaceInput?.focus();
          replaceInput?.select();
        } else {
          findInput.focus();
          findInput.select();
        }
      } else {
        findInput.focus();
        findInput.select();
      }
    },
  };
  controllers.set(view, controller);

  const dispose = render(
    () => (
      <div class="dg-qe-find" classList={{ "is-expanded": expanded() && !hideReplace() }} role="search">
        <Show when={!hideReplace()} fallback={<span class="dg-qe-find-expand is-hidden" />}>
          <button
            type="button"
            class="dg-qe-find-expand"
            classList={{ "is-on": expanded() }}
            aria-expanded={expanded()}
            aria-label="Toggle replace"
            {...tip("Toggle replace", "Ctrl+H")}
            onClick={() => setExpanded(!expanded())}
          >
            <Icon name="chevronRight" size={14} />
          </button>
        </Show>
        <div class="dg-qe-find-rows">
          <div class="dg-qe-find-row">
            <div class="dg-qe-find-field">
              <input
                ref={findInput}
                main-field="true"
                class="dg-qe-find-input"
                classList={{ "is-error": bad() }}
                type="text"
                name="search"
                placeholder="Find"
                aria-label="Find"
                spellcheck={false}
                autocomplete="off"
                value={spec().search}
                onInput={(e) => commitQuery(view, withQuery(spec(), { search: e.currentTarget.value }), true)}
              />
              <div class="dg-qe-find-opts">
                {toggle("caseSensitive", "Match case", "Match case", "Alt+C", "Aa")}
                {toggle("wholeWord", "Match whole word", "Match whole word", "Alt+W", "ab", " is-word")}
                {toggle("regexp", "Use regular expression", "Use regular expression", "Alt+R", ".*")}
              </div>
            </div>
            <span class="dg-qe-find-count" classList={{ "is-error": bad() }} role="status" aria-live="polite">{text()}</span>
            <IconButton icon="arrowUp" label="Previous match" shortcut="Shift+Enter" onClick={() => findPrevious(view)} />
            <IconButton icon="arrowDown" label="Next match" shortcut="Enter" onClick={() => findNext(view)} />
            <IconButton icon="close" label="Close" shortcut="Escape" onClick={() => closeSearchPanel(view)} />
          </div>
          <Show when={expanded() && !hideReplace()}>
            <div class="dg-qe-find-row" classList={{ "is-locked": fixed !== undefined }} {...tip(fixed)}>
              <div class="dg-qe-find-field">
                <input
                  ref={replaceInput}
                  class="dg-qe-find-input is-plain"
                  type="text"
                  name="replace"
                  placeholder="Replace"
                  aria-label="Replace"
                  disabled={fixed !== undefined}
                  spellcheck={false}
                  autocomplete="off"
                  value={spec().replace}
                  onInput={(e) => commitQuery(view, withQuery(spec(), { replace: e.currentTarget.value }), false)}
                />
              </div>
              <IconButton icon="replace" label="Replace" shortcut="Enter" disabled={!canReplace()} onClick={() => replaceNext(view)} />
              <IconButton icon="replaceAll" label="Replace all" shortcut="Ctrl+Alt+Enter" disabled={!canReplace()} onClick={() => replaceAll(view)} />
            </div>
          </Show>
        </div>
      </div>
    ),
    dom,
  );

  dom.addEventListener("keydown", (e) => {
    if (runScopeHandlers(view, e, "search-panel")) {
      e.preventDefault();
    } else if (e.key === "Enter" && !e.isComposing) {
      if (e.target === findInput) {
        e.preventDefault();
        (e.shiftKey ? findPrevious : findNext)(view);
      } else if (e.target === replaceInput) {
        e.preventDefault();
        replaceNext(view);
      }
    }
  });

  // A tab that was swapped in may hold an older query: the session query wins. It cannot dispatch while the view updates.
  queueMicrotask(() => {
    if (controllers.get(view) === controller && !sameQuery(session, getSearchQuery(view.state))) {
      view.dispatch({ effects: setSearchQuery.of(session) });
    }
  });

  return {
    dom,
    top: true,
    update(u: ViewUpdate) {
      const q = getSearchQuery(u.state);
      const changed = !sameQuery(q, getSearchQuery(u.startState));
      if (changed) {
        session = q;
        setSpec(q);
      }
      if (changed || u.docChanged) scheduleCount(u.state);
      else if (u.selectionSet && pending === undefined) setStats(statsAt(list, u.state.selection.main.from, u.state.selection.main.to));
      setReadOnly(u.state.readOnly);
    },
    destroy() {
      if (controllers.get(view) === controller) controllers.delete(view);
      clearTimeout(pending);
      clearTimeout(seekTimers.get(view));
      dispose();
      ui.disposeRoot();
    },
  };
}
