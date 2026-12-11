/**
 * The "Search" view of the Remote files dialog: a search in the text of all the files of the branch, like the Search view
 * of VS Code. A search field with Match case / Match whole word / Use regular expression, a replace row that is disabled
 * (the files of a branch are read-only), "files to include / exclude", a summary line with its buttons, and the results
 * grouped by file. The search runs 300 ms after the last change (Enter runs it at once); an answer that is no longer the
 * last one asked for is dropped (`seq`).
 *
 * The backend gives the matching lines (`api.revGrep`); the matches to highlight come from `search.ts`. A click on a
 * result tells the dialog to open the file at that line (`onOpen`); the dialog puts the query into the find widget.
 * The view stays mounted while the file tree is shown, so the query and the results are still there when the user comes back.
 */
import { type JSX, Match, type Setter, Show, Switch, batch, createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import * as api from "../../api/tauri";
import { toApiError } from "../../api/tauri";
import {
  Badge, Button, EmptyState, Icon, IconButton, Spinner, Tree, type TreeApi, createExpanded, fileIconFor, openContextMenu, tip,
} from "../../components/ui";
import { READ_ONLY_TIP } from "./codeEditor";
import {
  type ResultFile, type ResultMatch, type ResultNode, type SearchOptions, type Span, buildResults, escapeRegExp, flattenMatches, parseGlobs,
  previewPieces, regexError, resultFileId, stepResult, summaryText,
} from "./search";

/** What the dialog needs to open a result. */
export interface OpenResult {
  path: string;
  /** 1-based. */
  line: number;
  /** The first match of the line, or null. */
  columns: Span | null;
  /** The options the search ran with. */
  query: SearchOptions;
  /** The keyboard focus goes to the editor (Enter or a double-click), else it stays in the results. */
  focus: boolean;
}

export interface SearchApi {
  /** Focuses the search field and selects its text; `seed` (the selection of the editor) replaces the text first. */
  focus(seed?: string | null): void;
  /** F4 (`1`) and Shift+F4 (`-1`): open the next or previous result. */
  step(dir: 1 | -1): void;
  hasResults(): boolean;
}

export interface RemoteSearchProps {
  repoId: string;
  /** The commit to search (`tree().oid`); null until the files are loaded. */
  oid: string | null;
  /** The name of the revision, for the texts. */
  rev: string;
  onOpen: (r: OpenResult) => void;
  /** The file is shown in the file tree. */
  onShowInTree: (path: string) => void;
  onCopyPath: (path: string) => void;
  apiRef: (api: SearchApi) => void;
}

type Phase = "idle" | "waiting" | "searching" | "done" | "error";

interface Found {
  files: ResultFile[];
  lines: number;
  truncated: boolean;
  /** The options the search ran with (the highlight and the find widget use them, not what is typed now). */
  used: SearchOptions;
}

const DEBOUNCE_MS = 300;

export function RemoteSearch(props: RemoteSearchProps): JSX.Element {
  let input: HTMLInputElement | undefined;
  let treeApi: TreeApi | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;

  const [pattern, setPattern] = createSignal("");
  const [caseSensitive, setCaseSensitive] = createSignal(false);
  const [wholeWord, setWholeWord] = createSignal(false);
  const [regex, setRegex] = createSignal(false);
  const [include, setInclude] = createSignal("");
  const [exclude, setExclude] = createSignal("");
  const [showReplace, setShowReplace] = createSignal(false);
  const [showDetails, setShowDetails] = createSignal(false);

  const [phase, setPhase] = createSignal<Phase>("idle");
  const [found, setFound] = createSignal<Found | null>(null);
  const [error, setError] = createSignal("");
  const [expanded, ex] = createExpanded();
  const [selectedId, setSelectedId] = createSignal<string | null>(null);

  const options = createMemo<SearchOptions>(() => ({ pattern: pattern(), caseSensitive: caseSensitive(), wholeWord: wholeWord(), regex: regex() }));
  const regexMessage = createMemo(() => regexError(options()));
  const key = createMemo(() => JSON.stringify([options(), parseGlobs(include()), parseGlobs(exclude()), props.repoId, props.oid]));

  const forget = (): void => {
    batch(() => {
      setFound(null);
      setError("");
      setSelectedId(null);
    });
  };

  const run = (mine: number): void => {
    const o = untrack(options);
    const oid = props.oid;
    if (!oid) return;
    api.revGrep(props.repoId, oid, { ...o, include: parseGlobs(untrack(include)), exclude: parseGlobs(untrack(exclude)) }).then(
      (res) => {
        if (mine !== seq) return;
        const files = buildResults(res.files, o);
        batch(() => {
          setFound({ files, lines: flattenMatches(files).length, truncated: res.truncated, used: o });
          ex.set(new Set(files.map((f) => f.id)));
          setSelectedId(null);
          setError("");
          setPhase("done");
        });
      },
      (e: unknown) => {
        if (mine !== seq) return;
        batch(() => {
          setFound(null);
          setError(toApiError(e).message);
          setPhase("error");
        });
      },
    );
  };

  /** Plans a search: a new one cancels the one in flight and the one waiting. `now` skips the pause. */
  const schedule = (now: boolean): void => {
    clearTimeout(timer);
    const mine = ++seq;
    if (untrack(pattern) === "" || untrack(regexMessage)) {
      batch(() => {
        forget();
        setPhase("idle");
      });
      return;
    }
    if (!props.oid) {
      // the tree of another revision is loading: the old results belong to the previous one
      batch(() => {
        forget();
        setPhase("waiting");
      });
      return;
    }
    setPhase("searching");
    timer = setTimeout(() => run(mine), now ? 0 : DEBOUNCE_MS);
  };

  createEffect(on(key, () => schedule(false)));
  onCleanup(() => {
    clearTimeout(timer);
    seq++;
  });

  const flat = createMemo(() => flattenMatches(found()?.files ?? []));
  const allIds = () => (found()?.files ?? []).map((f) => f.id);
  const collapsed = () => expanded().size === 0;

  const open = (m: ResultMatch, focus: boolean): void => {
    const f = found();
    if (!f) return;
    setSelectedId(m.id);
    props.onOpen({ path: m.path, line: m.line, columns: m.first, query: f.used, focus });
  };

  const step = (dir: 1 | -1): void => {
    const m = stepResult(flat(), selectedId(), dir);
    if (!m) return;
    const fileId = resultFileId(m.path);
    if (!expanded().has(fileId)) ex.expand(fileId);
    open(m, false);
    queueMicrotask(() => treeApi?.scrollToId(m.id, "auto"));
  };

  props.apiRef({
    focus(seed) {
      if (seed) setPattern(regex() ? escapeRegExp(seed) : seed);
      input?.focus();
      input?.select();
    },
    step,
    hasResults: () => flat().length > 0,
  });

  const clear = (): void => {
    batch(() => {
      setPattern("");
      setInclude("");
      setExclude("");
    });
    input?.focus();
  };

  const toggleOption = (set: Setter<boolean>): void => {
    set((v) => !v);
  };

  const onInputKey = (e: KeyboardEvent): void => {
    if (e.isComposing) return;
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      const k = e.key.toLowerCase();
      const set = k === "c" ? setCaseSensitive : k === "w" ? setWholeWord : k === "r" ? setRegex : null;
      if (set) {
        e.preventDefault();
        toggleOption(set);
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      schedule(true);
    } else if (e.key === "ArrowDown" && flat().length > 0) {
      e.preventDefault();
      if (!selectedId()) setSelectedId(flat()[0].id);
      treeApi?.focus();
    } else if (e.key === "Escape" && pattern() !== "") {
      // like the filter of the file tree: the first Escape clears the field, the next one closes the dialog
      e.preventDefault();
      setPattern("");
    }
  };

  const toggle = (label: string, shortcut: string, on: () => boolean, set: Setter<boolean>, content: string, extra = "") => (
    <button
      type="button"
      class={`dg-remote-sf-opt${extra}`}
      classList={{ "is-on": on() }}
      aria-pressed={on()}
      aria-label={label}
      {...tip(label, shortcut)}
      onClick={() => {
        toggleOption(set);
        input?.focus();
      }}
    >
      {content}
    </button>
  );

  const menu = (n: ResultNode, e: MouseEvent): void => {
    openContextMenu(e, [
      { label: "Open", icon: "file", onSelect: () => open(n.kind === "file" ? n.children[0] : n, true), disabled: n.kind === "file" && n.children.length === 0 },
      { label: "Show in the file tree", icon: "tree", onSelect: () => props.onShowInTree(n.path) },
      { separator: true },
      { label: "Copy path", icon: "copy", onSelect: () => props.onCopyPath(n.path) },
    ]);
  };

  const renderNode = (n: ResultNode): JSX.Element => {
    if (n.kind === "file") {
      return (
        <>
          <Icon name={fileIconFor(n.path)} size={14} class="dg-remote-node-icon" />
          <span class="dg-remote-sr-name">{n.name}</span>
          <Show when={n.dir}>
            <span class="dg-remote-sr-dir">{n.dir}</span>
          </Show>
          <span class="dg-remote-sr-count">
            <Badge>{n.children.length}</Badge>
          </span>
        </>
      );
    }
    return (
      <>
        <span class="dg-remote-sr-text">
          <Show when={n.preview.cutLeft}>
            <span class="dg-remote-sr-ellipsis">…</span>
          </Show>
          {previewPieces(n.preview).map((p) => (p.hit ? <span class="dg-remote-hit">{p.text}</span> : p.text))}
          <Show when={n.preview.cutRight}>
            <span class="dg-remote-sr-ellipsis">…</span>
          </Show>
        </span>
        <span class="dg-remote-sr-line" {...tip(`Line ${n.line}`)}>
          {n.line}
        </span>
      </>
    );
  };

  const summary = () => {
    const f = found();
    if (!f) return "";
    if (f.lines === 0) return "No results";
    return summaryText(f.lines, f.files.length, f.truncated);
  };

  return (
    <div class="dg-remote-search">
      <div class="dg-remote-sf" role="search">
        <div class="dg-remote-sf-main">
          <button
            type="button"
            class="dg-remote-sf-expand"
            classList={{ "is-on": showReplace() }}
            aria-expanded={showReplace()}
            aria-label="Toggle replace"
            {...tip("Toggle replace")}
            onClick={() => setShowReplace(!showReplace())}
          >
            <Icon name="chevronRight" size={14} />
          </button>
          <div class="dg-remote-sf-rows">
            <div class="dg-remote-sf-field">
              <input
                ref={(el) => (input = el)}
                class="dg-remote-sf-input has-opts"
                classList={{ "is-error": !!regexMessage() }}
                type="text"
                name="project-search"
                placeholder="Search"
                aria-label={`Search the files of ${props.rev}`}
                aria-invalid={regexMessage() ? true : undefined}
                spellcheck={false}
                autocomplete="off"
                value={pattern()}
                onInput={(e) => setPattern(e.currentTarget.value)}
                onKeyDown={onInputKey}
              />
              <div class="dg-remote-sf-opts">
                {toggle("Match case", "Alt+C", caseSensitive, setCaseSensitive, "Aa")}
                {toggle("Match whole word", "Alt+W", wholeWord, setWholeWord, "ab", " is-word")}
                {toggle("Use regular expression", "Alt+R", regex, setRegex, ".*")}
              </div>
            </div>
            <Show when={showReplace()}>
              <div class="dg-remote-sf-replace" {...tip(READ_ONLY_TIP)}>
                <div class="dg-remote-sf-field">
                  <input class="dg-remote-sf-input" type="text" name="project-replace" placeholder="Replace" aria-label="Replace" disabled spellcheck={false} />
                </div>
                <IconButton icon="replaceAll" label="Replace all" disabled />
              </div>
            </Show>
            <Show when={showDetails()}>
              <label class="dg-remote-sf-label" for="dg-remote-include">
                files to include
              </label>
              <input
                id="dg-remote-include"
                class="dg-remote-sf-input"
                type="text"
                name="include"
                placeholder="e.g. *.ts, src/**"
                spellcheck={false}
                autocomplete="off"
                value={include()}
                onInput={(e) => setInclude(e.currentTarget.value)}
                onKeyDown={(e) => e.key === "Enter" && !e.isComposing && (e.preventDefault(), schedule(true))}
              />
              <label class="dg-remote-sf-label" for="dg-remote-exclude">
                files to exclude
              </label>
              <input
                id="dg-remote-exclude"
                class="dg-remote-sf-input"
                type="text"
                name="exclude"
                placeholder="e.g. *.test.ts, docs/**"
                spellcheck={false}
                autocomplete="off"
                value={exclude()}
                onInput={(e) => setExclude(e.currentTarget.value)}
                onKeyDown={(e) => e.key === "Enter" && !e.isComposing && (e.preventDefault(), schedule(true))}
              />
            </Show>
          </div>
        </div>
      </div>

      <div class="dg-remote-sr-summary" role="status" aria-live="polite">
        <Switch>
          <Match when={regexMessage()}>
            <span class="dg-remote-sr-error" title={regexMessage() ?? ""}>
              {regexMessage()}
            </span>
          </Match>
          <Match when={true}>
            <span class="dg-remote-sr-total">{summary()}</span>
          </Match>
        </Switch>
        <Show when={phase() === "searching" || phase() === "waiting"}>
          <Spinner />
        </Show>
        <span class="dg-grow" />
        <IconButton icon="more" label="Toggle search details (files to include and exclude)" size="small" active={showDetails()} onClick={() => setShowDetails(!showDetails())} />
        <IconButton icon="refresh" label="Search again" size="small" disabled={pattern() === "" || !!regexMessage()} onClick={() => schedule(true)} />
        <IconButton
          icon={collapsed() ? "expand" : "collapse"}
          label={collapsed() ? "Expand all" : "Collapse all"}
          size="small"
          disabled={(found()?.files.length ?? 0) === 0}
          onClick={() => (collapsed() ? ex.set(new Set(allIds())) : ex.clear())}
        />
        <IconButton icon="close" label="Clear the search" size="small" disabled={pattern() === "" && include() === "" && exclude() === ""} onClick={clear} />
      </div>

      <Switch>
        <Match when={phase() === "error"}>
          <div class="dg-remote-note-box" role="alert">
            <Icon name="error" size={16} />
            <span class="dg-selectable">{error()}</span>
            <div class="dg-remote-note-actions">
              <Button size="small" onClick={() => schedule(true)}>
                Retry
              </Button>
            </div>
          </div>
        </Match>
        <Match when={found() && found()?.lines === 0 && phase() === "done"}>
          <EmptyState icon="search" title="No results found">
            {`Nothing in ${props.rev} matches “${found()?.used.pattern}”. Check Match case, Match whole word and the files to include and exclude.`}
          </EmptyState>
        </Match>
        <Match when={found() && (found()?.files.length ?? 0) > 0}>
          <Tree<ResultNode>
            class={"dg-remote-tree dg-remote-sr-tree" + (phase() === "searching" ? " is-stale" : "")}
            ariaLabel={`Search results in ${props.rev}`}
            roots={(found()?.files ?? []) as ResultNode[]}
            getId={(n) => n.id}
            getChildren={(n) => (n.kind === "file" ? n.children : undefined)}
            expanded={expanded()}
            onExpandedChange={ex.set}
            selectedId={selectedId()}
            onSelect={(_, id) => setSelectedId(id)}
            onRowClick={(n) => open(n.kind === "file" ? n.children[0] : n, false)}
            onActivate={(n) => {
              if (n.kind === "match") open(n, true);
              else if (expanded().has(n.id)) ex.collapse(n.id);
              else ex.expand(n.id);
            }}
            onContextMenu={menu}
            rowClass={(n) => (n.kind === "match" ? "dg-remote-sr-row" : undefined)}
            renderNode={renderNode}
            apiRef={(a) => (treeApi = a)}
          />
        </Match>
        <Match when={phase() === "searching" || phase() === "waiting"}>
          <div class="dg-remote-note-box">
            <Spinner />
            <span>{phase() === "waiting" ? "Loading files…" : "Searching…"}</span>
          </div>
        </Match>
        <Match when={true}>
          <EmptyState icon="search" title="Search the branch">
            {`Type to search the text of every file of ${props.rev}. Ctrl+Shift+F opens this view, F4 and Shift+F4 go to the next and the previous result.`}
          </EmptyState>
        </Match>
      </Switch>
      <Show when={found()?.truncated}>
        <div class="dg-remote-cut" role="note">
          <Icon name="info" size={14} />
          The search stopped early (result limit or time limit) after {found()?.lines} results. Narrow it with the files to include and exclude.
        </div>
      </Show>
    </div>
  );
}
