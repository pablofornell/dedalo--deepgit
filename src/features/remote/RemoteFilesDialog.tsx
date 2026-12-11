/**
 * The Remote files dialog (dialog "remoteFiles"): the files of a remote branch as a clean clone has them, without the
 * untracked and ignored files of the disk. Opened with `actions.remoteFiles(repoId, rev?)`; without `rev` it shows the
 * upstream of the checked-out branch (`defaultRev`).
 *
 * The side column (right of the content by default, `settings.remoteTreeSide`) holds the repository (when the project has
 * several), the branch, a Fetch button (the remote branch is only as new as the last fetch) and a switch between two views:
 * "Files" (a filter and the folder tree of the branch; a file that the disk holds differently has a mark, "M" other content
 * on this computer or "D" not on this computer; "Show local-only files" adds, dimmed, what only the disk has) and "Search"
 * (`RemoteSearch.tsx`, a search in the text of all the files of the branch, like the Search view of VS Code).
 * The content column shows the selected file as it is in the branch, in a read-only code view with syntax colours and the find
 * widget of the quick editor (`CodeView.tsx`); a Markdown file opens as a rendered page (`markdown/MarkdownView.tsx`) with a
 * Preview / Code switch. A local-only path, a submodule and a binary file show a note.
 *
 * The tree loads again when the repository changes (a fetch moves the remote branch), and keeps the selected file.
 */
import { type JSX, Match, Show, Switch, batch, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack } from "solid-js";
import * as api from "../../api/tauri";
import { toApiError } from "../../api/tauri";
import type { RevTree } from "../../api/types";
import { isImagePath } from "../../api/imageFiles";
import {
  Button, Checkbox, EmptyState, Icon, IconButton, RepoChip, SearchField, SegmentedControl, Select, Spinner, Tree, type TreeApi,
  copyText, createExpanded, fileIconFor, osPath, plural, shortOid, splitPath, toast, type DialogComponentProps,
} from "../../components/ui";
import * as actions from "../../state/actions";
import { formatDate } from "../../state/dates";
import type { RemoteFilesProps } from "../../state/dialogs";
import { repoVersion } from "../../state/events";
import { lastFetchAt } from "../../state/fetchAge";
import { trackOverlay } from "../../state/keymap";
import { repoRefs } from "../../state/refs";
import { settings } from "../../state/settings";
import { projectRepos, repoById } from "../../state/workspace";
import { type CodeApi, CodeView, type RevealTarget } from "./CodeView";
import { MAX_MARKDOWN_PREVIEW_BYTES } from "./markdown/markdown";
import { MarkdownView } from "./markdown/MarkdownView";
import {
  MAX_PREVIEW_BYTES, type RemoteFile, type RemoteNode, buildRemoteTree, defaultRev, formatSize, isMarkdownPath, isRemoteRev, localStateText,
  looksBinary, remoteFileId, revOptions, treeCounts,
} from "./model";
import { type OpenResult, RemoteSearch, type SearchApi } from "./RemoteSearch";
import "./remote.css";

type Phase = "idle" | "loading" | "ready" | "error";

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), .cm-content';

/** "Show local-only files" is remembered while the app runs. Off by default: the point is the clean tree. */
const [showLocalPref, setShowLocalPref] = createSignal(false);

/** A Markdown file shows as a page ("preview") or as its text ("code"). The choice is remembered while the app runs. */
const [markdownPref, setMarkdownPref] = createSignal<"preview" | "code">("preview");

type SideView = "files" | "search";

interface Preview {
  path: string;
  text: string;
  binary: boolean;
  empty: boolean;
  /** The file is larger than what the backend reads. */
  cut: boolean;
}

export function RemoteFilesDialog(props: RemoteFilesProps & DialogComponentProps<void>): JSX.Element {
  let box: HTMLDivElement | undefined;
  let search: HTMLInputElement | undefined;
  let treeApi: TreeApi | undefined;
  let searchApi: SearchApi | undefined;
  const previous = document.activeElement as HTMLElement | null;
  trackOverlay(() => true);
  onCleanup(() => previous?.focus?.());

  const [repoId, setRepoId] = createSignal(props.repoId);
  /** The revision asked for; null until the refs say which one is the default. */
  const [rev, setRev] = createSignal<string | null>(props.rev ?? null);
  const [query, setQuery] = createSignal("");
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [expanded, ex] = createExpanded();
  const [retry, setRetry] = createSignal(0);
  const [fetching, setFetching] = createSignal(false);
  const [sideView, setSideView] = createSignal<SideView>("files");
  const [codeApi, setCodeApi] = createSignal<CodeApi | null>(null);
  /** A result of the search waiting to be shown in the code view. */
  const [target, setTarget] = createSignal<RevealTarget | null>(null);
  let targetSeq = 0;
  /** The find widget was open in the code view that went away (another file): the next one opens it again. */
  let findWasOpen = false;
  /** The Markdown file that a find or a search result switched to its text. */
  const [codeFor, setCodeFor] = createSignal<string | null>(null);

  const repo = () => repoById(repoId());
  const multiRepo = () => projectRepos().length > 1;
  const refs = createMemo(() => repoRefs(repoId())());
  const noRemote = () => {
    const r = refs();
    return !!r && r.remote.length === 0;
  };

  // The default revision, once the refs are in: the upstream of the checked-out branch.
  createEffect(() => {
    const r = refs();
    if (!r || rev() !== null) return;
    // no remote branch: the last commit is the clean state there is
    setRev(defaultRev(r) ?? "HEAD");
  });

  // ---------------------------------------------------------------- the tree of the revision

  const [phase, setPhase] = createSignal<Phase>("idle");
  const [error, setError] = createSignal("");
  const [tree, setTree] = createSignal<RevTree | null>(null);

  let seq = 0;
  createEffect(
    on([repoId, rev, retry, () => repoVersion(repoId())], ([id, r], prev) => {
      const mine = ++seq;
      if (!r) {
        batch(() => {
          setTree(null);
          setPhase("idle");
        });
        return;
      }
      // A refresh of the same revision (a fetch, a commit) keeps the old tree on screen until the new one is in.
      const same = !!prev && prev[0] === id && prev[1] === r && untrack(phase) === "ready";
      if (!same) {
        batch(() => {
          setTree(null);
          setSelectedId(null);
          ex.clear();
          setPhase("loading");
        });
      }
      api.revTree(id, r).then(
        (t) => {
          if (mine !== seq) return;
          batch(() => {
            setTree(t);
            setError("");
            setPhase("ready");
          });
        },
        (e: unknown) => {
          if (mine !== seq) return;
          batch(() => {
            setTree(null);
            setError(toApiError(e).message);
            setPhase("error");
          });
        },
      );
    }),
  );

  const counts = createMemo(() => {
    const t = tree();
    return t ? treeCounts(t) : null;
  });
  const localOnlyCount = () => {
    const c = counts();
    return c ? c.added + c.untracked + c.ignored : 0;
  };
  const built = createMemo(() => {
    const t = tree();
    return t ? buildRemoteTree(t, showLocalPref(), query()) : null;
  });
  const searching = () => query().trim() !== "";
  // While a filter is active every folder starts open, so each match is in sight; the user can still close one. The
  // folders the user had opened come back when the filter is cleared.
  const [searchClosed, setSearchClosed] = createSignal<ReadonlySet<string>>(new Set());
  createEffect(on(query, () => setSearchClosed(new Set<string>())));
  const shownExpanded = createMemo(() => {
    if (!searching()) return expanded();
    const closed = searchClosed();
    return new Set((built()?.dirIds ?? []).filter((id) => !closed.has(id)));
  });
  const setShownExpanded = (next: Set<string>): void => {
    if (searching()) setSearchClosed(new Set((built()?.dirIds ?? []).filter((id) => !next.has(id))));
    else ex.set(next);
  };

  const nodeById = createMemo(() => {
    const m = new Map<string, RemoteNode>();
    const walk = (nodes: readonly RemoteNode[]) => {
      for (const n of nodes) {
        m.set(n.id, n);
        if (n.kind === "dir") walk(n.children);
      }
    };
    walk(built()?.roots ?? []);
    return m;
  });
  const selected = createMemo<RemoteNode | null>(() => {
    const id = selectedId();
    return id ? (nodeById().get(id) ?? null) : null;
  });
  const selectedFile = createMemo<RemoteFile | null>(() => {
    const n = selected();
    return n && n.kind === "file" ? n : null;
  });

  // ---------------------------------------------------------------- the content of the selected file

  const [preview, setPreview] = createSignal<Preview | null>(null);
  const [previewPhase, setPreviewPhase] = createSignal<Phase>("idle");
  const [previewError, setPreviewError] = createSignal("");

  /** What to read: the path in the commit of the tree, for a regular file or a symlink of the revision. */
  const previewKey = createMemo(() => {
    const f = selectedFile();
    const t = tree();
    if (!f || !t || !f.entry || f.entry.kind === "submodule") return null;
    return `${t.oid}\0${f.path}`;
  });

  let previewSeq = 0;
  createEffect(
    on(previewKey, (key) => {
      const mine = ++previewSeq;
      if (!key) {
        batch(() => {
          setPreview(null);
          setPreviewPhase("idle");
        });
        return;
      }
      const [oid, path] = key.split("\0");
      const f = untrack(selectedFile);
      batch(() => {
        setPreviewPhase("loading");
        setPreviewError("");
      });
      api.fileContent(untrack(repoId), oid, path).then(
        (text) => {
          if (mine !== previewSeq) return;
          const binary = looksBinary(text);
          batch(() => {
            setPreview({ path, text, binary, empty: !binary && /^(\r?\n)?$/.test(text), cut: (f?.entry?.size ?? 0) > MAX_PREVIEW_BYTES });
            setPreviewPhase("ready");
          });
        },
        (e: unknown) => {
          if (mine !== previewSeq) return;
          batch(() => {
            setPreview(null);
            setPreviewError(toApiError(e).message);
            setPreviewPhase("error");
          });
        },
      );
    }),
  );

  /** The code view or the page can be shown: a text file of the branch is loaded. */
  const hasText = (): boolean => previewPhase() === "ready" && !!preview() && !preview()?.binary && !preview()?.empty && !!selectedFile();
  /** A Markdown file small enough to render as a page; a larger one opens as code. */
  const isMarkdown = (): boolean =>
    !!selectedFile() && isMarkdownPath(selectedFile()?.path ?? "") && (selectedFile()?.entry?.size ?? 0) <= MAX_MARKDOWN_PREVIEW_BYTES;
  /** "preview" (the rendered page) or "code" for the selected file. */
  const markdownMode = (): "preview" | "code" => (codeFor() === selectedFile()?.path ? "code" : markdownPref());
  const showPage = (): boolean => isMarkdown() && markdownMode() === "preview";

  const chooseMarkdown = (m: "preview" | "code"): void => {
    batch(() => {
      setMarkdownPref(m);
      setCodeFor(null);
    });
  };

  /** Reads a picture of the page from the same commit as the page (`file_images`, the new side of the commit). */
  const resolveImage = async (rel: string): Promise<string | null> => {
    const oid = tree()?.oid;
    if (!oid || !isImagePath(rel)) return null;
    const side = (await api.fileImages(repoId(), { kind: "commit", oid }, rel)).new;
    return side?.data ? `data:${side.mime};base64,${side.data}` : null;
  };

  // a target of a search result that was not applied to a file the user moved away from
  createEffect(
    on(
      () => selectedFile()?.path,
      (path) => {
        if (untrack(target)?.path !== path) setTarget(null);
      },
      { defer: true },
    ),
  );

  // ---------------------------------------------------------------- actions

  const changeRepo = (id: string): void => {
    if (id === repoId()) return;
    batch(() => {
      setRepoId(id);
      setRev(null);
      setQuery("");
    });
  };

  const changeRev = (r: string): void => {
    if (r === rev()) return;
    setRev(r);
  };

  const fetchNow = async (): Promise<void> => {
    if (fetching()) return;
    setFetching(true);
    try {
      await actions.fetch(repoId());
    } finally {
      setFetching(false);
    }
  };

  const copyPath = async (path: string): Promise<void> => {
    if (await copyText(osPath(path))) toast({ kind: "success", title: "Copied path", timeout: 2000 });
  };

  /** The local copy can be opened when it is a file on the disk. */
  const canOpenLocal = (f: RemoteFile): boolean =>
    !f.folder && (f.entry ? f.entry.kind === "file" && f.entry.local !== "missing" : f.localOnly !== null);

  const openLocal = (f: RemoteFile): void => {
    void actions.editFile(repoId(), f.path);
  };

  const fetchedText = createMemo(() => {
    repoVersion(repoId());
    const at = lastFetchAt(repoId());
    return at ? `Last fetch ${formatDate(Math.floor(at / 1000))}` : "No fetch seen yet";
  });

  // ---------------------------------------------------------------- search results, find

  /** Opens the folders above a file in the tree and puts the file in sight (when the tree is shown). */
  const revealInTree = (path: string): void => {
    const parts = path.split("/");
    parts.pop();
    const open = new Set(expanded());
    let dir = "";
    for (const part of parts) {
      dir = dir ? `${dir}/${part}` : part;
      open.add(`d:${dir}`);
    }
    ex.set(open);
    queueMicrotask(() => sideView() === "files" && treeApi?.scrollToId(remoteFileId(path), "center"));
  };

  /** Shows a result of the search: the file is selected, opened at the line, and the find widget gets the query. */
  const openResult = (r: OpenResult): void => {
    const id = remoteFileId(r.path);
    // the filter of the tree may hide the file: the selection needs it in the tree
    if (!nodeById().has(id)) setQuery("");
    batch(() => {
      setSelectedId(id);
      // a find and a search result in a Markdown file work on its text
      if (isMarkdownPath(r.path)) setCodeFor(r.path);
      setTarget({ seq: ++targetSeq, path: r.path, line: r.line, columns: r.columns, query: r.query, focus: r.focus });
    });
    revealInTree(r.path);
  };

  const showInTree = (path: string): void => {
    const id = remoteFileId(path);
    if (!nodeById().has(id)) setQuery("");
    batch(() => {
      setSelectedId(id);
      setSideView("files");
    });
    revealInTree(path);
  };

  /** Ctrl+Shift+F: the Search view, its field focused, filled with the selection of the code view when there is one. */
  const focusSearch = (): void => {
    const seed = codeApi()?.selection() ?? null;
    setSideView("search");
    searchApi?.focus(seed);
  };

  /** Ctrl+F / Ctrl+H: the find widget of the code view; a Markdown page switches to its text first. */
  const findInFile = (replace: boolean): void => {
    if (!hasText()) return;
    const path = selectedFile()?.path;
    if (showPage() && path) setCodeFor(path);
    queueMicrotask(() => codeApi()?.openFind(replace));
  };

  const focusFilter = (): void => {
    setSideView("files");
    search?.focus();
    search?.select();
  };

  // back in the tree: the selected file is in sight again
  createEffect(
    on(sideView, (v) => {
      const id = untrack(selectedId);
      if (v === "files" && id) queueMicrotask(() => treeApi?.scrollToId(id, "auto"));
    }, { defer: true }),
  );

  // ---------------------------------------------------------------- keyboard and focus

  const onKeyDown = (e: KeyboardEvent): void => {
    const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
    const key = e.key.toLowerCase();
    if (e.key === "Escape") {
      if (e.defaultPrevented) return;
      e.preventDefault();
      if (searching() && document.activeElement === search) {
        setQuery("");
        return;
      }
      props.close();
    } else if (mod && e.shiftKey && key === "f") {
      e.preventDefault();
      focusSearch();
    } else if (mod && !e.shiftKey && key === "f") {
      // the code view and its widget handle Ctrl+F themselves; the rest of the dialog gets it here. With a file on screen
      // it finds in the file (VS Code does the same from the tree); without one, it goes to the field of the side column.
      if (e.defaultPrevented) return;
      e.preventDefault();
      if (hasText()) findInFile(false);
      else if (sideView() === "files") focusFilter();
      else searchApi?.focus();
    } else if (mod && !e.shiftKey && key === "h") {
      if (e.defaultPrevented) return;
      e.preventDefault();
      findInFile(true);
    } else if (e.key === "/" && !e.ctrlKey && !e.altKey && !e.metaKey && (e.target as Element | null)?.closest?.(".dg-remote-tree:not(.dg-remote-sr-tree)")) {
      // like on a Git host: "/" in the tree goes to the filter
      e.preventDefault();
      focusFilter();
    } else if (e.key === "F4" && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (!searchApi?.hasResults()) return;
      e.preventDefault();
      searchApi.step(e.shiftKey ? -1 : 1);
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

  const onSearchKey = (e: KeyboardEvent): void => {
    if (e.key === "ArrowDown" || e.key === "Enter") {
      e.preventDefault();
      const first = built()?.roots[0];
      if (first && !selectedId()) setSelectedId(first.id);
      treeApi?.focus();
    }
  };

  onMount(() => box?.focus());

  // ---------------------------------------------------------------- rows

  const revLabel = () => rev() ?? "the remote";

  const renderNode = (n: RemoteNode): JSX.Element => {
    if (n.kind === "dir") {
      return (
        <>
          <Icon name={shownExpanded().has(n.id) ? "folderOpen" : "folder"} size={14} class="dg-remote-node-icon" />
          <span class="dg-remote-node-name">{n.name}</span>
          <Show when={n.changed > 0}>
            <span class="dg-remote-dot is-changed" title={`${plural(n.changed, "file")} inside differ on this computer`} />
          </Show>
          <Show when={n.localOnly > 0 && n.files === 0}>
            <span class="dg-remote-tag">only here</span>
          </Show>
        </>
      );
    }
    const mark = () => {
      if (n.localOnly === "added") return { letter: "A", cls: "is-added" };
      if (n.localOnly === "untracked") return { letter: "U", cls: "is-untracked" };
      if (n.localOnly === "ignored") return { letter: "I", cls: "is-ignored" };
      if (n.entry?.local === "modified") return { letter: "M", cls: "is-modified" };
      if (n.entry?.local === "missing") return { letter: "D", cls: "is-missing" };
      return null;
    };
    const icon = () => (n.folder ? "folder" : n.entry?.kind === "submodule" ? "submodule" : fileIconFor(n.path));
    return (
      <>
        <Icon name={icon()} size={14} class="dg-remote-node-icon" />
        <span class="dg-remote-node-name">{n.name}</span>
        <Show when={mark()}>
          {(m) => (
            <span class={`dg-remote-mark ${m().cls}`} title={localStateText(n, revLabel())}>
              {m().letter}
            </span>
          )}
        </Show>
      </>
    );
  };

  const rowClass = (n: RemoteNode): string | undefined => {
    if (n.kind === "dir") return n.files === 0 ? "dg-remote-row is-local" : undefined;
    if (n.localOnly) return "dg-remote-row is-local";
    if (n.entry?.local === "missing") return "dg-remote-row is-missing";
    return undefined;
  };

  const revOpts = createMemo(() => revOptions(refs() ?? null, rev()));

  const headerNote = createMemo(() => {
    const r = rev();
    if (!r) return "";
    if (r === "HEAD") return "This repository has no remote. The files of the last commit are shown.";
    return isRemoteRev(refs() ?? null, r) ? "" : `${r} is not a remote branch: its files on this computer are shown.`;
  });

  // ---------------------------------------------------------------- view

  const treeLeft = () => settings.remoteTreeSide === "left";

  /** Repository, branch and fetch, the Files / Search switch, and the view that is on. Both views stay mounted. */
  const side = (
    <section class="dg-remote-side" aria-label="Files of the branch">
      <div class="dg-remote-controls">
        <Show when={multiRepo()}>
          <Select value={repoId()} options={projectRepos().map((r) => ({ value: r.id, label: r.name, icon: "repo" as const }))} onChange={changeRepo} ariaLabel="Repository" />
        </Show>
        <div class="dg-remote-revline">
          <div class="dg-remote-revpick">
            <Select
              value={rev() ?? undefined}
              options={revOpts()}
              onChange={changeRev}
              placeholder={noRemote() ? "No remote branch" : "Loading branches…"}
              disabled={revOpts().length === 0}
              ariaLabel="Branch"
            />
          </div>
          <IconButton
            icon="fetch"
            label={fetching() ? "Fetching…" : `Fetch ${repo()?.name ?? ""}: get the newest state of the remote. ${fetchedText()}.`}
            disabled={fetching() || noRemote()}
            onClick={() => void fetchNow()}
          />
        </div>
        <SegmentedControl
          label="View"
          value={sideView()}
          onChange={(v) => {
            setSideView(v);
            if (v === "search") searchApi?.focus();
          }}
          options={[
            { value: "files", label: "Files", icon: "tree", title: "The files of the branch" },
            { value: "search", label: "Search", icon: "search", title: "Search the text of all the files  Ctrl+Shift+F" },
          ]}
        />
      </div>

      <div class="dg-remote-view" hidden={sideView() !== "files"}>
        <div class="dg-remote-filter">
          <SearchField
            size="filter"
            aria-label="Filter files"
            placeholder="Filter files"
            shortcut="/"
            value={query()}
            inputRef={(el) => (search = el)}
            onInput={setQuery}
            onClear={() => search?.focus()}
            onKeyDown={onSearchKey}
          />
        </div>

        <Show when={counts()}>
          {(c) => (
            <div class="dg-remote-summary" role="status">
              <span class="dg-remote-summary-files">
                {searching() ? `${built()?.shownFiles ?? 0} of ${plural(c().files, "file")}` : plural(c().files, "file")}
              </span>
              <Show when={c().modified > 0}>
                <span class="dg-remote-chip is-modified" title={`Files that have other content on this computer than in ${revLabel()}`}>
                  {c().modified} changed here
                </span>
              </Show>
              <Show when={c().missing > 0}>
                <span class="dg-remote-chip is-missing" title={`Files of ${revLabel()} that are not on this computer`}>
                  {c().missing} missing here
                </span>
              </Show>
              <Show when={fetching()}>
                <Spinner />
              </Show>
            </div>
          )}
        </Show>

        <Switch>
          <Match when={phase() === "loading" || (phase() === "idle" && !refs())}>
            <div class="dg-remote-note-box">
              <Spinner />
              <span>Loading files…</span>
            </div>
          </Match>
          <Match when={phase() === "error"}>
            <div class="dg-remote-note-box" role="alert">
              <Icon name="error" size={16} />
              <span class="dg-selectable">{error()}</span>
              <div class="dg-remote-note-actions">
                <Button size="small" onClick={() => setRetry((n) => n + 1)}>
                  Retry
                </Button>
                <Show when={!noRemote()}>
                  <Button size="small" onClick={() => void fetchNow()} disabled={fetching()}>
                    Fetch
                  </Button>
                </Show>
              </div>
            </div>
          </Match>
          <Match when={built() && built()?.roots.length === 0}>
            <div class="dg-remote-note-box">{searching() ? "No file matches the filter." : `${revLabel()} has no files.`}</div>
          </Match>
          <Match when={built()}>
            {(b) => (
              <Tree
                class="dg-remote-tree"
                ariaLabel={`Files of ${revLabel()}`}
                roots={b().roots}
                getId={(n) => n.id}
                getChildren={(n) => (n.kind === "dir" ? n.children : undefined)}
                expanded={shownExpanded()}
                onExpandedChange={setShownExpanded}
                selectedId={selectedId()}
                onSelect={(_, id) => setSelectedId(id)}
                onActivate={(n, id) => {
                  if (n.kind !== "dir") return;
                  const next = new Set(shownExpanded());
                  if (next.has(id)) next.delete(id);
                  else next.add(id);
                  setShownExpanded(next);
                }}
                rowClass={rowClass}
                renderNode={renderNode}
                apiRef={(a) => (treeApi = a)}
              />
            )}
          </Match>
        </Switch>

        <Show when={tree()}>
          <div class="dg-remote-local">
            <Checkbox
              checked={showLocalPref()}
              onChange={setShowLocalPref}
              disabled={localOnlyCount() === 0}
              title="Untracked and ignored files, and files committed here but not in the branch. They are not in the branch."
              label={
                <span>
                  Show local-only files <span class="dg-remote-muted">({localOnlyCount()})</span>
                </span>
              }
            />
          </div>
        </Show>
      </div>

      <div class="dg-remote-view" hidden={sideView() !== "search"}>
        <RemoteSearch
          repoId={repoId()}
          oid={tree()?.oid ?? null}
          rev={revLabel()}
          onOpen={openResult}
          onShowInTree={showInTree}
          onCopyPath={(p) => void copyPath(p)}
          apiRef={(a) => (searchApi = a)}
        />
      </div>
    </section>
  );

  /** The selected file: its header and a code view, a page, or a note. */
  const content = (
    <section class="dg-remote-content" aria-label="File content">
      <Switch>
        <Match when={!selected() || selected()?.kind === "dir"}>
          <Show
            when={selected()}
            fallback={
              <EmptyState icon="remote" title="The clean branch">
                {rev() && rev() !== "HEAD"
                  ? `These are the files of ${rev()}, as a fresh clone has them. Files that are only on this computer are hidden. Select a file to read it, or press Ctrl+Shift+F to search them.`
                  : "Select a file to read it, or press Ctrl+Shift+F to search them."}
              </EmptyState>
            }
          >
            {(n) => {
              const d = n() as Extract<RemoteNode, { kind: "dir" }>;
              return (
                <EmptyState icon="folder" title={d.path}>
                  {`${plural(d.files, "file")} in ${revLabel()}` +
                    (d.changed > 0 ? `, ${d.changed} of them different on this computer` : "") +
                    (d.localOnly > 0 ? `. ${plural(d.localOnly, "path")} only on this computer` : "") +
                    "."}
                </EmptyState>
              );
            }}
          </Show>
        </Match>
        <Match when={selectedFile()}>
          {(f) => (
            <>
              <div class="dg-remote-file-head">
                <Icon name={f().folder ? "folder" : fileIconFor(f().path)} size={16} class="dg-remote-node-icon" />
                <span class="dg-remote-file-path" title={f().path}>
                  <span class="dg-remote-file-dir">{splitPath(f().path).dir}</span>
                  <span class="dg-remote-file-name">{splitPath(f().path).name}</span>
                </span>
                <Show when={f().entry?.size != null}>
                  <span class="dg-remote-muted">{formatSize(f().entry?.size ?? 0)}</span>
                </Show>
                <span class="dg-grow" />
                <Show when={f().localOnly || f().entry?.local !== "same"}>
                  <span class={`dg-remote-chip ${f().localOnly ? "is-local" : f().entry?.local === "missing" ? "is-missing" : "is-modified"}`}>
                    {f().localOnly ? "Only on this computer" : f().entry?.local === "missing" ? "Not on this computer" : "Changed on this computer"}
                  </span>
                </Show>
                <Show when={isMarkdown() && hasText()}>
                  <SegmentedControl
                    label="Markdown view"
                    value={markdownMode()}
                    onChange={chooseMarkdown}
                    options={[
                      { value: "preview", label: "Preview", title: "The page, as it reads on a Git host" },
                      { value: "code", label: "Code", title: "The Markdown text" },
                    ]}
                  />
                </Show>
                <IconButton icon="copy" label="Copy path" size="small" onClick={() => void copyPath(f().path)} />
                <Show when={canOpenLocal(f())}>
                  <Button size="small" onClick={() => openLocal(f())}>
                    Open local file
                  </Button>
                </Show>
              </div>
              <Switch>
                <Match when={f().localOnly}>
                  <EmptyState icon={f().localOnly === "ignored" ? "eye" : "file"} title={f().folder ? "Ignored folder" : "Not in the branch"}>
                    {localStateText(f(), revLabel())}. A fresh clone of {revLabel()} does not have it.
                  </EmptyState>
                </Match>
                <Match when={f().entry?.kind === "submodule"}>
                  <EmptyState icon="submodule" title="Submodule">
                    {f().path} is a submodule: another repository, with its own files.
                  </EmptyState>
                </Match>
                <Match when={previewPhase() === "loading"}>
                  <div class="dg-remote-state">
                    <Spinner />
                  </div>
                </Match>
                <Match when={previewPhase() === "error"}>
                  <EmptyState icon="error" title="Could not read the file">
                    {previewError()}
                  </EmptyState>
                </Match>
                <Match when={preview()?.binary}>
                  <EmptyState icon="fileBinary" title="Binary file">
                    {`${f().name} is not text${f().entry?.size != null ? ` (${formatSize(f().entry?.size ?? 0)})` : ""}.`}
                  </EmptyState>
                </Match>
                <Match when={preview()?.empty}>
                  <EmptyState icon="file" title="Empty file">
                    {f().name} has no content in {revLabel()}.
                  </EmptyState>
                </Match>
                <Match when={preview()}>
                  {(p) => (
                    <>
                      <Show when={p().cut}>
                        <div class="dg-remote-cut" role="note">
                          <Icon name="info" size={14} />
                          Only the first {formatSize(MAX_PREVIEW_BYTES)} of the file are shown.
                        </div>
                      </Show>
                      <Show
                        when={showPage()}
                        fallback={
                          <CodeView
                            text={p().text}
                            path={p().path}
                            target={target()}
                            reopenFind={findWasOpen}
                            onFindState={(open) => (findWasOpen = open)}
                            onApplied={(n) => target()?.seq === n && setTarget(null)}
                            apiRef={setCodeApi}
                          />
                        }
                      >
                        <MarkdownView class="dg-remote-md" source={p().text} path={p().path} resolveImage={resolveImage} />
                      </Show>
                    </>
                  )}
                </Match>
              </Switch>
            </>
          )}
        </Match>
      </Switch>
    </section>
  );

  return (
    <div class="dg-scrim dg-remote-scrim" onKeyDown={onKeyDown} onMouseDown={(e) => e.target === e.currentTarget && e.preventDefault()}>
      <div ref={box} class="dg-remote-window" role="dialog" aria-modal="true" aria-label={`Remote files of ${rev() ?? "the repository"}`} tabindex={-1}>
        <header class="dg-remote-head">
          <Icon name="remote" size={16} class="dg-remote-head-icon" />
          <h2 class="dg-remote-title">Remote files</h2>
          <Show when={rev()}>
            {(r) => (
              <span class="dg-remote-rev" title={tree() ? `${r()} at ${tree()?.oid}` : r()}>
                {r()}
                <Show when={tree()}>{(t) => <span class="dg-remote-oid">{shortOid(t().oid)}</span>}</Show>
              </span>
            )}
          </Show>
          <Show when={multiRepo() && repo()}>{(r) => <RepoChip name={r().name} />}</Show>
          <span class="dg-grow" />
          <IconButton icon="close" label="Close" onClick={() => props.close()} />
        </header>

        {/* The order in the DOM is the order of the Tab key: the content first when the tree is at the right. */}
        <div class="dg-remote-body" classList={{ "is-tree-left": treeLeft() }}>
          {treeLeft() ? [side, content] : [content, side]}
        </div>

        <footer class="dg-remote-foot">
          <span class="dg-remote-hint">
            {headerNote() || `${fetchedText()} · M changed here · D missing here · Ctrl+F finds in the file · Ctrl+Shift+F searches the branch · / filters the tree`}
          </span>
          <Button onClick={() => props.close()}>Close</Button>
        </footer>
      </div>
    </div>
  );
}
