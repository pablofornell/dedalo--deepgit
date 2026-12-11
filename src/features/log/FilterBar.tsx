/**
 * Filter bar of the log (DESIGN.md 5.5): text box, then chips with popups for repos, branch, author, date and path.
 * An active chip looks pressed; "Clear" resets everything.
 *
 * The bar adapts to the width of the log column (`filterFit.ts`): when the chips do not fit they lose their labels (icon
 * plus an accent dot when on), then the lowest-priority ones move into a "More filters" menu. The choice is measured, not
 * a fixed width, because an active chip can carry a long value ("Branch: feature/refunds +2").
 */
import { For, type JSX, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { Avatar, Checkbox, Icon, Popup, RepoIcon, SearchField, openMenu, plural } from "../../components/ui";
import type { IconName, MenuItem } from "../../components/ui";
import { shortcutLabel } from "../../state/keymap";
import { appearanceRev } from "../../state/metrics";
import { repoRefs } from "../../state/refs";
import { isRepoFilterActive, projectRepos, selectAllRepos, selectOnlyRepo, selectedRepoIds, summary, toggleRepo } from "../../state/workspace";
import { knownAuthors } from "./authors";
import { type FilterId, chooseStep, foldedAt, lastStep } from "./filterFit";
import {
  activeFilters, author, clearAllFilters, commitText, datePreset, path, refs, setAuthor, setDateRange, setPath, setRefs, since, textInput, typeText, until,
} from "./filters";
import { DATE_PRESETS, type DatePreset, branchChipLabel, dateChipLabel, parseDay, presetSince } from "./query";

const RECENT_PATHS = 8;
/** The popup rows handle the click; the checkbox is only a display. */
const noop = (): void => undefined;
const [recentPaths, setRecentPaths] = createSignal<string[]>([]);

/** Layout step of the bar (`filterFit.ts`): 0 full, 1 compact chips, 2+ filters folded into "More filters". */
const [fitStep, setFitStep] = createSignal(0);
const compact = (): boolean => fitStep() >= 1;
/** The "More filters" button: the anchor of a popup whose chip is folded away. */
let moreButton: HTMLButtonElement | undefined;
/** Opens the popup of a filter (the same as clicking its chip). Filled in by the chips. */
const openers: Partial<Record<FilterId, () => void>> = {};
/** The chip when it is on screen, else the "More filters" button. */
const anchorOf = (el: HTMLElement | undefined): HTMLElement | undefined => (el && el.getClientRects().length > 0 ? el : moreButton);

const dateActive = (): boolean => since() !== null || until() !== null;

interface FilterMeta {
  icon: IconName;
  /** Text of the chip. */
  label: () => string;
  /** Full text of the chip with its value, for the tooltip of a compact chip and the "More filters" menu. */
  full: () => string;
  active: () => boolean;
  hint: string;
}

const authorLabel = (): string => {
  const a = author();
  if (!a) return "Author";
  return knownAuthors().find((x) => x.email === a)?.name ?? a;
};

const META: Record<FilterId, FilterMeta> = {
  repos: {
    icon: "repo",
    label: () => `Repos: ${selectedRepoIds().length} of ${projectRepos().length}`,
    full: () => META.repos.label(),
    active: () => isRepoFilterActive(),
    hint: "Repositories shown in the log",
  },
  branch: { icon: "branch", label: () => branchChipLabel(refs()), full: () => branchChipLabel(refs()), active: () => refs().length > 0, hint: "Branches shown in the log" },
  author: { icon: "user", label: authorLabel, full: () => (author() ? `Author: ${authorLabel()}` : "Author"), active: () => !!author(), hint: "Filter by author" },
  date: {
    icon: "calendar",
    label: () => dateChipLabel(datePreset(), since(), until()),
    full: () => (dateActive() ? `Date: ${dateChipLabel(datePreset(), since(), until())}` : "Date"),
    active: dateActive,
    hint: "Filter by date",
  },
  path: { icon: "path", label: () => (path() ? `Path: ${path()}` : "Path"), full: () => META.path.label(), active: () => !!path(), hint: "Only commits that touch a file or folder" },
};

/** Filters that exist in this project (the Repos chip needs two repositories). */
const present = (): FilterId[] => (projectRepos().length > 1 ? ["repos", "branch", "author", "date", "path"] : ["branch", "author", "date", "path"]);
const folded = (): FilterId[] => foldedAt(fitStep(), present());

interface ChipProps {
  id: FilterId;
  label: string;
  icon?: IconName;
  leading?: JSX.Element;
  active: boolean;
  open: boolean;
  /** Moved into the "More filters" menu. */
  folded?: boolean;
  title?: string;
  onToggle: () => void;
  onClear?: () => void;
  ref?: (el: HTMLButtonElement) => void;
}

function Chip(props: ChipProps): JSX.Element {
  return (
    <button
      type="button"
      ref={(el) => props.ref?.(el)}
      class="dg-log-chip"
      classList={{ "is-on": props.active, "is-open": props.open, "is-hidden": props.folded }}
      aria-haspopup="dialog"
      aria-expanded={props.open}
      aria-label={props.label}
      title={compact() ? undefined : props.title}
      data-tip={compact() ? `${META[props.id].full()}\n${META[props.id].hint}` : undefined}
      onClick={() => props.onToggle()}
    >
      {props.leading}
      <Show when={props.icon}>{(i) => <Icon name={i()} size={14} class="dg-log-chip-icon" />}</Show>
      <span class="dg-log-chip-label">{props.label}</span>
      <Icon name="chevronDown" size={14} class="dg-log-chip-chev" />
      <Show when={props.active}>
        <span class="dg-log-chip-dot" aria-hidden="true" />
      </Show>
      <Show when={props.active && props.onClear}>
        <span
          class="dg-log-chip-clear"
          role="button"
          aria-label={`Clear ${props.label}`}
          title="Clear"
          onClick={(e) => {
            e.stopPropagation();
            props.onClear?.();
          }}
        >
          <Icon name="close" size={12} />
        </span>
      </Show>
    </button>
  );
}

/** Popup list with a search field on top (focused when the popup opens). */
function Search(props: { value: string; onInput: (v: string) => void; placeholder: string; onEnter?: () => void }): JSX.Element {
  let input: HTMLInputElement | undefined;
  onMount(() => queueMicrotask(() => input?.focus()));
  return (
    <div class="dg-log-pop-search">
      <SearchField
        size="filter"
        value={props.value}
        placeholder={props.placeholder}
        inputRef={(el) => (input = el)}
        onInput={props.onInput}
        onKeyDown={(e) => {
          if (e.key === "Enter") props.onEnter?.();
        }}
      />
    </div>
  );
}

// ---------------------------------------------------------------- repos

function ReposChip(): JSX.Element {
  const [open, setOpen] = createSignal(false);
  let anchor: HTMLButtonElement | undefined;
  const repos = projectRepos;
  openers.repos = () => setOpen(!open());
  return (
    <>
      <Chip
        id="repos"
        ref={(el) => (anchor = el)}
        label={META.repos.label()}
        leading={<Icon name="repo" size={14} />}
        active={isRepoFilterActive()}
        open={open()}
        folded={folded().includes("repos")}
        title={META.repos.hint}
        onToggle={() => setOpen(!open())}
        onClear={selectAllRepos}
      />
      <Popup open={open()} anchor={() => anchorOf(anchor)} onClose={() => setOpen(false)} label="Repositories" class="dg-log-pop">
        <div class="dg-log-pop-head">
          <span>Repositories</span>
          <button type="button" class="dg-log-pop-link" onClick={selectAllRepos} disabled={!isRepoFilterActive()}>All</button>
        </div>
        <div class="dg-log-pop-list">
          <For each={repos()}>
            {(r) => (
              <div class="dg-log-pop-item has-only" classList={{ "is-selected": selectedRepoIds().includes(r.id) }} onClick={() => toggleRepo(r.id)}>
                <Checkbox checked={selectedRepoIds().includes(r.id)} onChange={noop} ariaLabel={r.name} />
                <RepoIcon />
                <span class="dg-log-pop-text">{r.name}</span>
                <span class="dg-log-pop-meta">{summary(r.id)?.branch ?? ""}</span>
                <button
                  type="button"
                  class="dg-log-pop-only"
                  onClick={(e) => {
                    e.stopPropagation();
                    selectOnlyRepo(r.id);
                    setOpen(false);
                  }}
                >
                  Only this
                </button>
              </div>
            )}
          </For>
        </div>
      </Popup>
    </>
  );
}

// ---------------------------------------------------------------- branch

function BranchChip(): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const [q, setQ] = createSignal("");
  let anchor: HTMLButtonElement | undefined;

  const names = createMemo(() => {
    const local = new Set<string>();
    const remote = new Set<string>();
    for (const id of selectedRepoIds()) {
      const r = repoRefs(id)();
      if (!r) continue;
      for (const b of r.local) local.add(b.name);
      for (const b of r.remote) remote.add(b.fullName);
    }
    return { local: [...local].sort(), remote: [...remote].sort() };
  });
  const match = (n: string) => n.toLowerCase().includes(q().trim().toLowerCase());
  const toggle = (n: string) => setRefs(refs().includes(n) ? refs().filter((x) => x !== n) : [...refs(), n]);
  const row = (n: string, icon: IconName) => (
    <div class="dg-log-pop-item" classList={{ "is-selected": refs().includes(n) }} onClick={() => toggle(n)}>
      <Checkbox checked={refs().includes(n)} onChange={noop} ariaLabel={n} />
      <Icon name={icon} size={14} class="dg-log-pop-icon" />
      <span class="dg-log-pop-text">{n}</span>
    </div>
  );

  const toggleOpen = () => {
    setQ("");
    setOpen(!open());
  };
  openers.branch = toggleOpen;
  return (
    <>
      <Chip
        id="branch"
        ref={(el) => (anchor = el)}
        label={META.branch.label()}
        icon="branch"
        active={META.branch.active()}
        open={open()}
        folded={folded().includes("branch")}
        title={META.branch.hint}
        onToggle={toggleOpen}
        onClear={() => setRefs([])}
      />
      <Popup open={open()} anchor={() => anchorOf(anchor)} onClose={() => setOpen(false)} label="Branches" class="dg-log-pop dg-log-pop-wide">
        <Search value={q()} onInput={setQ} placeholder="Search branches" />
        <div class="dg-log-pop-list">
          <Show when={!q().trim()}>
            <div class="dg-log-pop-item" classList={{ "is-selected": refs().length === 0 }} onClick={() => setRefs([])}>
              <Checkbox checked={refs().length === 0} onChange={noop} ariaLabel="All branches" />
              <span class="dg-log-pop-text">All branches</span>
            </div>
            {row("HEAD", "commit")}
          </Show>
          <Show when={names().local.some(match)}>
            <div class="dg-log-pop-group">Local</div>
          </Show>
          <For each={names().local.filter(match).slice(0, 300)}>{(n) => row(n, "branch")}</For>
          <Show when={names().remote.some(match)}>
            <div class="dg-log-pop-group">Remote</div>
          </Show>
          <For each={names().remote.filter(match).slice(0, 300)}>{(n) => row(n, "remote")}</For>
        </div>
        <Show when={selectedRepoIds().length > 1}>
          <div class="dg-log-pop-foot">A name matches in every repository that has it.</div>
        </Show>
      </Popup>
    </>
  );
}

// ---------------------------------------------------------------- author

function AuthorChip(): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const [q, setQ] = createSignal("");
  let anchor: HTMLButtonElement | undefined;
  const list = createMemo(() => {
    const n = q().trim().toLowerCase();
    return knownAuthors().filter((a) => !n || a.name.toLowerCase().includes(n) || a.email.toLowerCase().includes(n)).slice(0, 200);
  });
  const pick = (value: string) => {
    setAuthor(value);
    setOpen(false);
  };
  const toggle = () => {
    setQ("");
    setOpen(!open());
  };
  openers.author = toggle;
  return (
    <>
      <Chip
        id="author"
        ref={(el) => (anchor = el)}
        label={META.author.label()}
        icon="user"
        active={META.author.active()}
        open={open()}
        folded={folded().includes("author")}
        title={META.author.hint}
        onToggle={toggle}
        onClear={() => setAuthor("")}
      />
      <Popup open={open()} anchor={() => anchorOf(anchor)} onClose={() => setOpen(false)} label="Authors" class="dg-log-pop dg-log-pop-wide">
        <Search value={q()} onInput={setQ} placeholder="Search authors" onEnter={() => q().trim() && pick(list()[0]?.email ?? q().trim())} />
        <div class="dg-log-pop-list">
          <div class="dg-log-pop-item" classList={{ "is-selected": !author() }} onClick={() => pick("")}>
            <span class="dg-log-pop-text">Any author</span>
          </div>
          <For each={list()}>
            {(a) => (
              <div class="dg-log-pop-item" classList={{ "is-selected": author() === a.email }} onClick={() => pick(a.email)}>
                <Avatar name={a.name} email={a.email} />
                <span class="dg-log-pop-text">{a.name}</span>
                <span class="dg-log-pop-meta">{a.count}</span>
              </div>
            )}
          </For>
          <Show when={q().trim() && list().length === 0}>
            <div class="dg-log-pop-item" onClick={() => pick(q().trim())}>
              <Icon name="search" size={14} class="dg-log-pop-icon" />
              <span class="dg-log-pop-text">Match "{q().trim()}"</span>
            </div>
          </Show>
        </div>
      </Popup>
    </>
  );
}

// ---------------------------------------------------------------- date

const dayString = (unix: number | null): string => {
  if (unix === null) return "";
  const d = new Date(unix * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

function DateChip(): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const [custom, setCustom] = createSignal(false);
  const [from, setFrom] = createSignal("");
  const [to, setTo] = createSignal("");
  let anchor: HTMLButtonElement | undefined;
  const active = dateActive;
  const applyCustom = () => {
    const a = parseDay(from());
    const b = parseDay(to());
    setDateRange("custom", a, b === null ? null : b + 86400 - 1);
    setOpen(false);
  };
  const toggle = () => {
    setCustom(datePreset() === "custom");
    setFrom(dayString(since()));
    setTo(dayString(until()));
    setOpen(!open());
  };
  openers.date = toggle;
  return (
    <>
      <Chip
        id="date"
        ref={(el) => (anchor = el)}
        label={META.date.label()}
        icon="calendar"
        active={active()}
        open={open()}
        folded={folded().includes("date")}
        title={META.date.hint}
        onToggle={toggle}
        onClear={() => setDateRange(null, null, null)}
      />
      <Popup open={open()} anchor={() => anchorOf(anchor)} onClose={() => setOpen(false)} label="Date" class="dg-log-pop">
        <div class="dg-log-pop-list">
          <div class="dg-log-pop-item" classList={{ "is-selected": !active() }} onClick={() => { setDateRange(null, null, null); setOpen(false); }}>
            <span class="dg-log-pop-text">Any time</span>
          </div>
          <For each={DATE_PRESETS}>
            {(p) => (
              <div
                class="dg-log-pop-item"
                classList={{ "is-selected": datePreset() === p.id }}
                onClick={() => {
                  setDateRange(p.id, presetSince(p.id, Date.now()), null);
                  setOpen(false);
                }}
              >
                <span class="dg-log-pop-text">{p.label}</span>
              </div>
            )}
          </For>
          <div class="dg-log-pop-item" classList={{ "is-selected": datePreset() === "custom" }} onClick={() => setCustom(!custom())}>
            <span class="dg-log-pop-text">Custom range…</span>
          </div>
        </div>
        <Show when={custom()}>
          <div class="dg-log-pop-custom">
            <label>
              <span>From</span>
              <input type="date" class="dg-log-date-input" value={from()} onInput={(e) => setFrom(e.currentTarget.value)} />
            </label>
            <label>
              <span>To</span>
              <input type="date" class="dg-log-date-input" value={to()} onInput={(e) => setTo(e.currentTarget.value)} />
            </label>
            <button type="button" class="dg-log-pop-apply" disabled={!parseDay(from()) && !parseDay(to())} onClick={applyCustom}>Apply</button>
          </div>
        </Show>
      </Popup>
    </>
  );
}

// ---------------------------------------------------------------- path

function PathChip(): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const [q, setQ] = createSignal("");
  let anchor: HTMLButtonElement | undefined;
  const apply = (value: string) => {
    const v = value.trim();
    setPath(v);
    if (v) setRecentPaths([v, ...recentPaths().filter((p) => p !== v)].slice(0, RECENT_PATHS));
    setOpen(false);
  };
  const toggle = () => {
    setQ(path());
    setOpen(!open());
  };
  openers.path = toggle;
  return (
    <>
      <Chip
        id="path"
        ref={(el) => (anchor = el)}
        label={META.path.label()}
        icon="path"
        active={META.path.active()}
        open={open()}
        folded={folded().includes("path")}
        title={META.path.hint}
        onToggle={toggle}
        onClear={() => setPath("")}
      />
      <Popup open={open()} anchor={() => anchorOf(anchor)} onClose={() => setOpen(false)} label="Path" class="dg-log-pop dg-log-pop-wide">
        <Search value={q()} onInput={setQ} placeholder="File or folder, e.g. src/refunds" onEnter={() => apply(q())} />
        <div class="dg-log-pop-list">
          <div class="dg-log-pop-item" onClick={() => apply(q())}>
            <Icon name="path" size={14} class="dg-log-pop-icon" />
            <span class="dg-log-pop-text">{q().trim() ? `Commits that touch ${q().trim()}` : "Type a path and press Enter"}</span>
          </div>
          <Show when={recentPaths().length > 0}>
            <div class="dg-log-pop-group">Recent</div>
            <For each={recentPaths()}>
              {(p) => (
                <div class="dg-log-pop-item" classList={{ "is-selected": path() === p }} onClick={() => apply(p)}>
                  <Icon name="file" size={14} class="dg-log-pop-icon" />
                  <span class="dg-log-pop-text">{p}</span>
                </div>
              )}
            </For>
          </Show>
        </div>
      </Popup>
    </>
  );
}

// ---------------------------------------------------------------- bar

export function FilterBar(props: { inputRef: (el: HTMLInputElement) => void }): JSX.Element {
  let bar: HTMLDivElement | undefined;

  /** True when something that is on screen ends past the content edge of the bar (the bar clips, it never scrolls). */
  const overflows = (): boolean => {
    if (!bar) return false;
    const limit = bar.getBoundingClientRect().right - parseFloat(getComputedStyle(bar).paddingRight);
    for (const child of bar.children) {
      if (child.getClientRects().length > 0 && child.getBoundingClientRect().right > limit + 0.5) return true;
    }
    return false;
  };
  const content = new MutationObserver(() => fit());
  const watch = () => bar && content.observe(bar, { childList: true, subtree: true, characterData: true });
  /** Takes the roomiest step that fits. Runs before paint (observer callbacks), so the bar never shows a clipped state. */
  const fit = () => {
    if (!bar || bar.getClientRects().length === 0) return; // the Log tab is hidden: nothing to measure
    content.disconnect(); // trying the steps edits the bar ("More filters" count): that is not a content change
    setFitStep(
      chooseStep(lastStep(present()), (s) => {
        setFitStep(s);
        return overflows();
      }),
    );
    watch();
  };

  onMount(() => {
    // The column is dragged (width), a label changes or a chip comes or goes (content), the font size changes (see below).
    const resize = new ResizeObserver(() => fit());
    if (bar) resize.observe(bar);
    watch();
    void document.fonts?.ready.then(fit);
    onCleanup(() => {
      resize.disconnect();
      content.disconnect();
    });
  });
  createEffect(on(appearanceRev, () => queueMicrotask(fit), { defer: true }));

  const moreItems = (): MenuItem[] =>
    folded().map((id) => ({ label: META[id].full(), icon: META[id].icon, checked: META[id].active(), tooltip: META[id].hint, onSelect: () => openers[id]?.() }));
  const moreActive = () => folded().filter((id) => META[id].active()).length;

  return (
    <div ref={bar} class="dg-log-filters" classList={{ "is-compact": compact() }} role="toolbar" aria-label="Log filters">
      <SearchField
        size="filter"
        class="dg-log-search"
        value={textInput()}
        placeholder="Filter by text or hash"
        shortcut={shortcutLabel("log.focusFilter")}
        aria-label="Filter by text or hash"
        inputRef={props.inputRef}
        onInput={typeText}
        onKeyDown={(e) => {
          if (e.key === "Enter") commitText();
          if (e.key === "Escape" && textInput()) typeText("");
        }}
      />
      <Show when={projectRepos().length > 1}>
        <ReposChip />
      </Show>
      <BranchChip />
      <AuthorChip />
      <DateChip />
      <PathChip />
      <button
        type="button"
        ref={(el) => (moreButton = el)}
        class="dg-log-chip dg-log-more"
        classList={{ "is-hidden": folded().length === 0, "is-on": moreActive() > 0 }}
        aria-haspopup="menu"
        aria-label={moreActive() > 0 ? `More filters, ${plural(moreActive(), "filter")} on` : "More filters"}
        data-tip={moreActive() > 0 ? `More filters\n${plural(moreActive(), "filter")} on` : "More filters"}
        onClick={(e) => openMenu(e.currentTarget, moreItems)}
      >
        <Icon name="more" size={14} />
        <Show when={moreActive() > 0}>
          <span class="dg-log-chip-count">{moreActive()}</span>
        </Show>
      </button>
      <Show when={activeFilters().length > 0}>
        <button type="button" class="dg-log-clear" onClick={clearAllFilters} title={`Clear ${plural(activeFilters().length, "filter")}  Ctrl+Shift+F`}>
          <Icon name="close" size={12} />
          <span class="dg-log-clear-label">Clear</span>
        </button>
      </Show>
    </div>
  );
}

export type { DatePreset };
