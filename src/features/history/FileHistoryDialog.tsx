/**
 * The File history dialog (dialog "fileHistory"): pick a file and see only its own commits across its whole life, renames
 * included (`git log --follow`), with the diff of the file in the selected commit. Opened with
 * `actions.fileHistory(repoId, path?)`: with a path it shows that file, without one it starts with the file picker.
 *
 * Left column: the repository (when the project has several), the file picker and the commits, newest first, in pages of
 * 200 (the next page loads when the list reaches its end). Up / Down / PageUp / PageDown / Home / End move in the list.
 * Right column: the commit (subject, hash, author, date) and the diff of the file in that commit. The picker lists the
 * files of the worktree; a path that is not in it can be typed too (a file that was deleted still has history).
 *
 * The diff is the `DiffViewer` of the diff feature, handed over by `registerHistoryDialogs` (see `diffSlot.ts`).
 */
import { type JSX, Match, Show, Switch, batch, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import * as api from "../../api/tauri";
import { toApiError } from "../../api/tauri";
import type { DiffSpec, FileHistoryEntry } from "../../api/types";
import {
  Avatar, Button, EmptyState, Icon, IconButton, RepoChip, SearchField, Select, Spinner, StatusLetter, VirtualList, type VirtualListApi,
  copyText, fileIconFor, plural, shortOid, splitPath, toast, type DialogComponentProps,
} from "../../components/ui";
import { formatDate, fullDate } from "../../state/dates";
import type { FileHistoryProps } from "../../state/dialogs";
import { trackOverlay } from "../../state/keymap";
import { cssPx } from "../../state/metrics";
import { jumpToCommit, setMainTab } from "../../state/selection";
import { projectRepos, repoById, selectedRepoIds, toggleRepo } from "../../state/workspace";
import { historyDiff } from "./diffSlot";
import { countLabel, diffOldPath, filterFiles, originNote, pathNote, typedPathOption } from "./model";
import "./history.css";

type Phase = "idle" | "loading" | "ready" | "error";

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
/** Load the next page when the rendered rows come this close to the end of the list. */
const LOAD_AHEAD = 30;

interface PickerRow {
  path: string;
  /** A path that is not in the file list, offered as typed. */
  typed: boolean;
}

export function FileHistoryDialog(props: FileHistoryProps & DialogComponentProps<void>): JSX.Element {
  let box: HTMLDivElement | undefined;
  let input: HTMLInputElement | undefined;
  let listApi: VirtualListApi | undefined;
  let pickApi: VirtualListApi | undefined;
  const previous = document.activeElement as HTMLElement | null;
  trackOverlay(() => true);
  onCleanup(() => previous?.focus?.());

  const Diff = historyDiff();

  const [repoId, setRepoId] = createSignal(props.repoId);
  const [path, setPath] = createSignal<string | null>(props.path ?? null);
  const [picking, setPicking] = createSignal(!props.path);
  const [query, setQuery] = createSignal("");
  const [active, setActive] = createSignal(0);

  const [files, setFiles] = createSignal<string[] | null>(null);
  const [filesError, setFilesError] = createSignal("");

  const [phase, setPhase] = createSignal<Phase>("idle");
  const [error, setError] = createSignal("");
  const [entries, setEntries] = createSignal<FileHistoryEntry[]>([]);
  const [hasMore, setHasMore] = createSignal(false);
  const [loadingMore, setLoadingMore] = createSignal(false);
  /** Why the last "older commits" request failed. While set, scrolling does not ask again: the Retry row does. */
  const [moreError, setMoreError] = createSignal("");
  const [selected, setSelected] = createSignal(0);
  const [retry, setRetry] = createSignal(0);

  const repo = () => repoById(repoId());
  const multiRepo = () => projectRepos().length > 1;
  const split = createMemo(() => splitPath(path() ?? ""));
  const current = () => entries()[selected()] ?? null;

  const pickerRowH = () => cssPx("--dg-file-row-height", 24);
  const rowH = () => cssPx("--dg-history-row-height", 44);

  // ---------------------------------------------------------------- the file list (the picker)

  let filesSeq = 0;
  createEffect(
    on(repoId, (id) => {
      const mine = ++filesSeq;
      setFiles(null);
      setFilesError("");
      api.listFiles(id).then(
        (l) => {
          if (mine === filesSeq) setFiles(l.files);
        },
        (e: unknown) => {
          if (mine === filesSeq) setFilesError(toApiError(e).message);
        },
      );
    }),
  );

  const results = createMemo<PickerRow[]>(() => {
    const all = files();
    if (!all) return [];
    const rows: PickerRow[] = filterFiles(all, query()).map((p) => ({ path: p, typed: false }));
    // Only when nothing matches: a part of a name is a search, a whole path that is not on disk (a deleted file) is a try.
    const typed = rows.length === 0 ? typedPathOption(all, query()) : null;
    if (typed) rows.push({ path: typed, typed: true });
    return rows;
  });

  // ---------------------------------------------------------------- the history of the file

  let seq = 0;
  createEffect(
    on([repoId, path, retry], ([id, p]) => {
      const mine = ++seq;
      batch(() => {
        setEntries([]);
        setHasMore(false);
        setLoadingMore(false);
        setMoreError("");
        setSelected(0);
        setError("");
        setPhase(p ? "loading" : "idle");
      });
      if (!p) return;
      api.fileHistory(id, p).then(
        (h) => {
          if (mine !== seq) return;
          batch(() => {
            setEntries(h.entries);
            setHasMore(h.hasMore);
            setPhase("ready");
          });
          if (!picking()) queueMicrotask(() => listApi?.focus());
        },
        (e: unknown) => {
          if (mine !== seq) return;
          batch(() => {
            setError(toApiError(e).message);
            setPhase("error");
          });
        },
      );
    }),
  );

  const loadMore = (): void => {
    const p = path();
    if (!p || !hasMore() || loadingMore() || moreError() || phase() !== "ready") return;
    const mine = seq;
    setLoadingMore(true);
    api.fileHistory(repoId(), p, entries().length).then(
      (h) => {
        if (mine !== seq) return;
        batch(() => {
          setEntries((old) => [...old, ...h.entries]);
          setHasMore(h.hasMore);
          setLoadingMore(false);
        });
      },
      (e: unknown) => {
        if (mine !== seq) return;
        batch(() => {
          setLoadingMore(false);
          setMoreError(toApiError(e).message);
        });
      },
    );
  };

  // ---------------------------------------------------------------- picking a file

  const startPicking = (): void => {
    batch(() => {
      setPicking(true);
      setQuery("");
      setActive(0);
    });
  };

  const stopPicking = (): void => {
    if (!path()) return;
    batch(() => {
      setPicking(false);
      setQuery("");
    });
  };

  const pick = (row: PickerRow | undefined): void => {
    if (!row) return;
    batch(() => {
      setPath(row.path);
      setPicking(false);
      setQuery("");
    });
    // the list takes the focus when the history is in (see the load effect); until then keep it off the picker
    queueMicrotask(() => listApi?.focus());
  };

  const changeRepo = (id: string): void => {
    if (id === repoId()) return;
    batch(() => {
      setRepoId(id);
      setPath(null);
    });
    startPicking();
    input?.focus();
  };

  const moveActive = (to: number): void => {
    const n = results().length;
    if (n === 0) return;
    const i = Math.max(0, Math.min(n - 1, to));
    setActive(i);
    pickApi?.scrollToIndex(i, "auto");
  };

  const onInputKey = (e: KeyboardEvent): void => {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        moveActive(active() + 1);
        break;
      case "ArrowUp":
        e.preventDefault();
        moveActive(active() - 1);
        break;
      case "PageDown":
        e.preventDefault();
        moveActive(active() + 8);
        break;
      case "PageUp":
        e.preventDefault();
        moveActive(active() - 8);
        break;
      case "Enter":
        e.preventDefault();
        pick(results()[active()]);
        break;
      case "Escape":
        // with a file shown, Esc only leaves the picker; the dialog closes on the next Esc
        if (path()) {
          e.preventDefault();
          stopPicking();
          listApi?.focus();
        }
        break;
    }
  };

  // ---------------------------------------------------------------- actions on the shown commit

  const copyHash = async (e: FileHistoryEntry): Promise<void> => {
    if (await copyText(e.oid)) toast({ kind: "success", title: "Copied hash", timeout: 2000 });
  };

  const showInLog = (e: FileHistoryEntry): void => {
    const id = repoId();
    if (!selectedRepoIds().includes(id)) toggleRepo(id);
    jumpToCommit({ repoId: id, oid: e.oid });
    setMainTab("log");
    props.close();
  };

  const spec = createMemo<DiffSpec | null>(() => {
    const c = current();
    return c ? { kind: "commit", oid: c.oid, parent: null } : null;
  });

  // ---------------------------------------------------------------- keyboard and focus

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Escape") {
      if (e.defaultPrevented) return;
      e.preventDefault();
      props.close();
    } else if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === "p" || e.key.toLowerCase() === "o")) {
      // Ctrl+P / Ctrl+O: change the file
      e.preventDefault();
      startPicking();
      input?.focus();
    } else if (e.key === "Tab" && box) {
      const items = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === box)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  onMount(() => {
    if (picking()) input?.focus();
    else box?.focus();
  });

  // ---------------------------------------------------------------- rows

  const renderPickerRow = (i: number): JSX.Element => {
    const row = () => results()[i];
    return (
      <Show when={row()}>
        {(r) => {
          const sp = () => splitPath(r().path);
          return (
            <div
              class="dg-hist-pick-row"
              classList={{ "is-active": i === active() }}
              role="option"
              aria-selected={i === active()}
              title={r().path}
              onMouseMove={() => i !== active() && setActive(i)}
              onClick={() => pick(r())}
            >
              <Icon name={r().typed ? "search" : fileIconFor(r().path)} size={14} class="dg-hist-pick-icon" />
              <Show when={r().typed} fallback={<span class="dg-hist-pick-name">{sp().name}</span>}>
                <span class="dg-hist-pick-name">Show history of {r().path}</span>
              </Show>
              <Show when={!r().typed}>
                <span class="dg-hist-pick-dir">{sp().dir}</span>
              </Show>
            </div>
          );
        }}
      </Show>
    );
  };

  const renderRow = (i: number): JSX.Element => {
    const entry = () => entries()[i];
    return (
      <Show when={entry()}>
        {(e) => {
          const note = () => pathNote(e(), path() ?? "");
          return (
            <div class="dg-hist-row" classList={{ "is-selected": i === selected() }} role="option" aria-selected={i === selected()} onClick={() => setSelected(i)}>
              <div class="dg-hist-row-top">
                <StatusLetter status={e().status} />
                <span class="dg-hist-subject" title={e().subject}>
                  {e().subject}
                </span>
              </div>
              <div class="dg-hist-row-meta">
                <span class="dg-hist-oid">{e().shortOid}</span>
                <span class="dg-hist-author" title={e().authorName}>
                  {e().authorName}
                </span>
                <span class="dg-hist-date" data-tip={fullDate(e().authorTime)}>
                  {formatDate(e().authorTime)}
                </span>
                <Show when={note()}>{(n) => <span class="dg-hist-note" title={n()}>{n()}</span>}</Show>
              </div>
            </div>
          );
        }}
      </Show>
    );
  };

  const repoOptions = () => projectRepos().map((r) => ({ value: r.id, label: r.name }));

  // ---------------------------------------------------------------- view

  return (
    <div class="dg-scrim dg-hist-scrim" onKeyDown={onKeyDown} onMouseDown={(e) => e.target === e.currentTarget && e.preventDefault()}>
      <div ref={box} class="dg-hist-window" role="dialog" aria-modal="true" aria-label={path() ? `File history of ${path()}` : "File history"} tabindex={-1}>
        <header class="dg-hist-head">
          <Icon name="log" size={16} class="dg-hist-head-icon" />
          <h2 class="dg-hist-title">File history</h2>
          <Show when={path()}>
            <span class="dg-hist-path" title={path() ?? ""}>
              <span class="dg-hist-dir">{split().dir}</span>
              <span class="dg-hist-name">{split().name}</span>
            </span>
          </Show>
          <Show when={multiRepo() && repo()}>{(r) => <RepoChip name={r().name} />}</Show>
          <span class="dg-grow" />
          <IconButton icon="close" label="Close" onClick={() => props.close()} />
        </header>

        <div class="dg-hist-body">
          <section class="dg-hist-left" aria-label="Commits of the file">
            <div class="dg-hist-picker">
              <Show when={multiRepo()}>
                <Select value={repoId()} options={repoOptions()} onChange={changeRepo} ariaLabel="Repository" />
              </Show>
              <SearchField
                size="filter"
                aria-label="File"
                aria-autocomplete="list"
                placeholder={path() ?? "Type a file name or path"}
                shortcut="Ctrl+P"
                value={picking() ? query() : (path() ?? "")}
                inputRef={(el) => (input = el)}
                onFocus={() => !picking() && startPicking()}
                onBlur={() => stopPicking()}
                onInput={(v) => batch(() => {
                  if (!picking()) setPicking(true);
                  setQuery(v);
                  setActive(0);
                })}
                onClear={() => input?.focus()}
                onKeyDown={onInputKey}
              />
            </div>

            <Show
              when={!picking()}
              fallback={
                <Switch>
                  <Match when={filesError()}>
                    <div class="dg-hist-note-box" role="alert">
                      <Icon name="error" size={16} />
                      <span class="dg-selectable">{filesError()}</span>
                    </div>
                  </Match>
                  <Match when={files() === null}>
                    <div class="dg-hist-note-box">
                      <Spinner />
                      <span>Loading files…</span>
                    </div>
                  </Match>
                  <Match when={results().length === 0}>
                    <div class="dg-hist-note-box">{query().trim() ? "No file matches." : "This repository has no files."}</div>
                  </Match>
                  <Match when={true}>
                    {/* the list is not focusable (the input keeps the focus), and a click must not blur the input before it lands */}
                    <div class="dg-hist-pick" onMouseDown={(e) => e.preventDefault()}>
                      <VirtualList
                        class="dg-hist-vlist"
                        ariaLabel="Files"
                        count={results().length}
                        rowHeight={pickerRowH()}
                        overscan={10}
                        renderRow={renderPickerRow}
                        apiRef={(a) => (pickApi = a)}
                      />
                    </div>
                  </Match>
                </Switch>
              }
            >
              <Switch>
                <Match when={phase() === "loading"}>
                  <div class="dg-hist-note-box">
                    <Spinner />
                    <span>Loading history…</span>
                  </div>
                </Match>
                <Match when={phase() === "error"}>
                  <div class="dg-hist-note-box" role="alert">
                    <Icon name="error" size={16} />
                    <span class="dg-selectable">{error()}</span>
                    <Button size="small" onClick={() => setRetry((n) => n + 1)}>
                      Retry
                    </Button>
                  </div>
                </Match>
                <Match when={phase() === "ready" && entries().length === 0}>
                  <div class="dg-hist-note-box">No commit touched this file.</div>
                </Match>
                <Match when={phase() === "ready"}>
                  <div class="dg-hist-count" role="status">
                    <span>{countLabel(entries().length, hasMore())}</span>
                    <Show when={loadingMore()}>
                      <Spinner />
                    </Show>
                  </div>
                  <VirtualList
                    class="dg-hist-vlist dg-hist-commits"
                    ariaLabel="Commits"
                    count={entries().length}
                    rowHeight={rowH()}
                    overscan={20}
                    selectedIndex={selected()}
                    onSelect={setSelected}
                    onRangeChange={(_, end) => end >= entries().length - LOAD_AHEAD && loadMore()}
                    renderRow={renderRow}
                    apiRef={(a) => (listApi = a)}
                  />
                  <Show when={moreError()}>
                    <div class="dg-hist-more-error" role="alert">
                      <Icon name="error" size={14} />
                      <span class="dg-hist-more-error-text dg-selectable" title={moreError()}>
                        Could not load older commits. {moreError()}
                      </span>
                      <Button
                        size="small"
                        onClick={() => {
                          setMoreError("");
                          loadMore();
                        }}
                      >
                        Retry
                      </Button>
                    </div>
                  </Show>
                </Match>
              </Switch>
            </Show>
          </section>

          <section class="dg-hist-right" aria-label="Change">
            <Switch>
              <Match when={!path()}>
                <EmptyState icon="log" title="No file selected">
                  Pick a file to see every commit that touched it, renames included, and what each one changed.
                </EmptyState>
              </Match>
              <Match when={phase() === "loading"}>
                <div class="dg-hist-state">
                  <Spinner />
                </div>
              </Match>
              <Match when={phase() === "error"}>
                <EmptyState icon="error" title="Could not read the history">
                  {error()}
                </EmptyState>
              </Match>
              <Match when={phase() === "ready" && entries().length === 0}>
                <EmptyState icon="file" title="No history for this file">
                  No commit of the current branch touched {path()}. It may be new and not committed yet, or it may exist only on another branch.
                </EmptyState>
              </Match>
              <Match when={current()}>
                {(c) => (
                  <>
                    <div class="dg-hist-commit">
                      <div class="dg-hist-commit-main">
                        <div class="dg-hist-commit-subject dg-selectable">{c().subject}</div>
                        <div class="dg-hist-commit-meta">
                          <span class="dg-hist-oid dg-selectable" title={c().oid}>{shortOid(c().oid)}</span>
                          <Avatar name={c().authorName} email={c().authorEmail} size={16} />
                          <span class="dg-hist-commit-author dg-selectable" title={c().authorEmail}>{c().authorName}</span>
                          <span data-tip={fullDate(c().authorTime)}>{formatDate(c().authorTime)}</span>
                          <Show when={originNote(c())}>
                            {(n) => <span class="dg-hist-note dg-selectable">{n()}</span>}
                          </Show>
                          <span class="dg-hist-position">{`${selected() + 1} of ${countLabel(entries().length, hasMore())}`}</span>
                        </div>
                      </div>
                      <IconButton icon="copy" label="Copy hash" size="small" onClick={() => void copyHash(c())} />
                      <Button size="small" onClick={() => showInLog(c())}>
                        Show in Log
                      </Button>
                    </div>
                    <div class="dg-hist-diff">
                      <Show when={Diff && spec()} fallback={<EmptyState icon="file" title="No diff viewer">The diff viewer is not available.</EmptyState>}>
                        {(s) => {
                          const View = Diff as NonNullable<typeof Diff>;
                          return <View repoId={repoId()} spec={s()} path={c().path} oldPath={diffOldPath(c())} />;
                        }}
                      </Show>
                    </div>
                  </>
                )}
              </Match>
            </Switch>
          </section>
        </div>

        <footer class="dg-hist-foot">
          <span class="dg-hist-hint">
            {!path()
              ? "Type to find a file · Up and Down choose · Enter opens"
              : entries().length === 0
                ? "Ctrl+P changes the file"
                : `${plural(entries().length, "commit")}${hasMore() ? " loaded" : ""} · Up and Down move in the list · Ctrl+P changes the file`}
          </span>
          <Button onClick={() => props.close()}>Close</Button>
        </footer>
      </div>
    </div>
  );
}
