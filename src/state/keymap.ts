/**
 * The single keyboard registry (DESIGN.md section 8). Every shortcut of the app is registered here so
 * the palette, menus and tooltips can list it.
 *
 *   const off = register("log.focusFilter", "Ctrl+F", () => input.focus(), { title: "Focus the text filter", group: "Log" });
 *   register("palette.open", ["Shift Shift", "Ctrl+K"], openPalette);      // double-tap and chord
 *   register("tool.console", "Alt+9", toggleConsole, () => hasProject());   // `when` condition
 *   onCleanup(off);
 *
 * Key syntax: modifiers `Ctrl` (= Cmd on macOS; physical Ctrl stays Ctrl elsewhere), `Alt`, `Shift`, `Meta` joined by `+`, then the key:
 * a letter or digit (`K`, `9`), a symbol (`` ` ``, `,`, `[`, `-`, `=`), or a name (`Enter`, `Esc`, `Space`, `Delete`,
 * `Backspace`, `Tab`, `Up`, `Down`, `Left`, `Right`, `PageUp`, `PageDown`, `Home`, `End`, `F1`..`F12`, `Plus` = the "+" character with or without Shift).
 * Space-separated tokens are a sequence typed within 300 ms: `Shift Shift` is a double tap.
 *
 * Plain keys and Ctrl/Cmd chords do not fire while an input, textarea or editable element has focus,
 * unless `allowInInput` is set (Alt chords still do). While a menu, popup or dialog is open no binding fires
 * unless it sets `allowInOverlay` (the overlay owns the keyboard). A handler that returns `false` lets the event continue (no preventDefault).
 *
 * The keys in `register` are the defaults. The user can change them in Settings > Keymap: those changes are overrides
 * by binding id (see "user overrides" below). `keysFor`, `shortcutLabel`, `bindings` and the dispatch always use the
 * effective keys (the override when there is one, else the defaults).
 */
import { batch, createEffect, createSignal, onCleanup } from "solid-js";
import { loadPersisted, removePersisted, savePersisted } from "./persist";

export interface BindingOptions {
  /** Binding is active only while this returns true. */
  when?: () => boolean;
  /** Human title for the palette ("Fetch all repositories"). */
  title?: string;
  /** Palette group ("Global", "Log", "Diff"). */
  group?: string;
  /** Fire even when a text field has focus (needed for plain keys and Ctrl/Cmd chords; Alt chords always fire). */
  allowInInput?: boolean;
  /** Fire even while a context menu, popup or dialog is open (default: the overlay owns the keyboard). */
  allowInOverlay?: boolean;
}

export type KeyHandler = (e?: KeyboardEvent) => void | boolean;

export interface Binding {
  id: string;
  keys: string[];
  title?: string;
  group?: string;
}

interface Entry {
  id: string;
  /** Keys as registered (the defaults). */
  defaults: string[];
  title?: string;
  group?: string;
  /** Parsed effective keys (the override, or the defaults). */
  sequences: string[][];
  handler: KeyHandler;
  when?: () => boolean;
  allowInInput: boolean;
  allowInOverlay: boolean;
}

const SEQ_WINDOW_MS = 300;
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

const entries: Entry[] = [];
const [version, setVersion] = createSignal(0);

/** What the Keymap settings page needs to know about a binding, also after its feature unregistered it. */
interface Known {
  id: string;
  title?: string;
  group?: string;
  defaults: string[];
}
/** Every binding registered since the app started, in registration order. Unregistering does not remove it. */
const known = new Map<string, Known>();

// ---------------------------------------------------------------- user overrides

/** What the user changed: binding id -> its key alternatives. An empty list means unbound. Bindings not listed keep their defaults. */
export type KeyOverrides = Record<string, string[]>;

/** Canonical form of one shortcut ("ctrl+k" -> "Ctrl+K", "shift  shift" -> "Shift Shift"); "" when there are no keys. */
export function normalizeKeys(keys: string): string {
  return parse(keys).join(" ");
}

/** Canonical list: every entry normalised, empty and repeated ones dropped. */
export function cleanKeys(list: readonly string[]): string[] {
  const out: string[] = [];
  for (const k of list) {
    const n = normalizeKeys(k);
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

/** True when both lists hold the same shortcuts in the same order. */
export function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  const x = cleanKeys(a);
  const y = cleanKeys(b);
  return x.length === y.length && x.every((k, i) => k === y[i]);
}

/** Reads the stored overrides: anything that is not `{ id: string[] }` is dropped, keys are normalised. */
export function sanitizeOverrides(raw: unknown): KeyOverrides {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: KeyOverrides = {};
  for (const [id, v] of Object.entries(raw)) {
    if (Array.isArray(v)) out[id] = cleanKeys(v.filter((k): k is string => typeof k === "string"));
  }
  return out;
}

/** Effective keys: the override if there is one (also an empty one), else the defaults. */
export function mergeKeys(defaults: readonly string[], override: readonly string[] | undefined): string[] {
  return override ? [...override] : [...defaults];
}

/** New overrides with `keys` set for `id`. An override equal to the defaults is not kept. */
export function withKeys(overrides: KeyOverrides, id: string, keys: readonly string[], defaults: readonly string[]): KeyOverrides {
  const next = { ...overrides };
  const list = cleanKeys(keys);
  if (sameKeys(list, defaults)) delete next[id];
  else next[id] = list;
  return next;
}

/** `current` with `keys` put at `index` (replacing that shortcut), or added at the end when `index` is null. */
export function placeKeys(current: readonly string[], index: number | null, keys: string): string[] {
  const list = [...current];
  if (index !== null && index >= 0 && index < list.length) list[index] = keys;
  else list.push(keys);
  return cleanKeys(list);
}

/** Ids of the other bindings that already use the shortcut `keys`. */
export function findConflicts(rows: readonly { id: string; keys: readonly string[] }[], id: string, keys: string): string[] {
  const k = normalizeKeys(keys);
  if (!k) return [];
  return rows.filter((r) => r.id !== id && cleanKeys(r.keys).includes(k)).map((r) => r.id);
}

const OVERRIDES_KEY = "keymap";
const [overrides, setOverrides] = createSignal<KeyOverrides>(sanitizeOverrides(loadPersisted<unknown>(OVERRIDES_KEY, {})));

const effectiveOf = (id: string, defaults: string[]): string[] => mergeKeys(defaults, overrides()[id]);

function commitOverrides(next: KeyOverrides): void {
  batch(() => {
    setOverrides(next);
    // parse the effective keys of every entry again
    for (const e of entries) e.sequences = mergeKeys(e.defaults, next[e.id]).map(parse);
  });
  if (Object.keys(next).length === 0) removePersisted(OVERRIDES_KEY);
  else savePersisted(OVERRIDES_KEY, next);
}

/** One row of the Keymap settings page. */
export interface BindingInfo {
  id: string;
  title?: string;
  group?: string;
  /** Keys the feature registered. */
  defaults: string[];
  /** Keys in use (the user's, or the defaults). */
  keys: string[];
  /** The user changed the keys (also: removed them all). */
  modified: boolean;
}

/**
 * Every binding seen since the app started, also those whose feature is not mounted now (their keys still apply when it
 * mounts again). A feature that registers lazily (the diff viewer) shows up after its first use. Reactive.
 */
export function bindingInfos(): BindingInfo[] {
  version();
  const o = overrides();
  return [...known.values()].map((k) => ({
    id: k.id, title: k.title, group: k.group, defaults: [...k.defaults], keys: mergeKeys(k.defaults, o[k.id]), modified: k.id in o,
  }));
}

/** Sets the keys of a binding (an empty list unbinds it). Back to the defaults when equal to them. */
export function setBindingKeys(id: string, keys: readonly string[]): void {
  commitOverrides(withKeys(overrides(), id, keys, known.get(id)?.defaults ?? []));
}

/**
 * Puts the shortcut `keys` on a binding (at `index`, or added when `index` is null) and takes it away from the bindings in
 * `takeFrom` (the user chose to replace them), in one step.
 */
export function assignKeys(id: string, index: number | null, keys: string, takeFrom: readonly string[] = []): void {
  const k = normalizeKeys(keys);
  if (!k) return;
  const infos = new Map(bindingInfos().map((b) => [b.id, b]));
  let next = overrides();
  for (const other of takeFrom) {
    const b = infos.get(other);
    if (b) next = withKeys(next, other, b.keys.filter((x) => normalizeKeys(x) !== k), b.defaults);
  }
  next = withKeys(next, id, placeKeys(infos.get(id)?.keys ?? [], index, k), infos.get(id)?.defaults ?? []);
  commitOverrides(next);
}

/** Puts one binding back to its default keys. */
export function resetBindingKeys(id: string): void {
  if (!(id in overrides())) return;
  const next = { ...overrides() };
  delete next[id];
  commitOverrides(next);
}

/** Puts every binding back to its default keys. */
export function resetAllBindingKeys(): void {
  if (Object.keys(overrides()).length > 0) commitOverrides({});
}

// ---------------------------------------------------------------- suspending (capturing keys)

let suspended = 0;

/** While suspended no binding fires (the Keymap page is capturing a new shortcut). Call the returned function to resume. */
export function suspendKeymap(): () => void {
  suspended++;
  buffer = [];
  let released = false;
  return () => {
    if (released) return;
    released = true;
    suspended = Math.max(0, suspended - 1);
  };
}

// ---------------------------------------------------------------- overlays (menus, popups, dialogs)

const [overlays, setOverlays] = createSignal(0);

/** True while a context menu, popup or dialog is open: the keymap stays quiet then (see `allowInOverlay`). */
export const isOverlayOpen = (): boolean => overlays() > 0;

/** Marks an overlay as open; call the returned function when it closes. Used by `Menu`, `Popup` and `Dialog`. */
export function openOverlay(): () => void {
  setOverlays((n) => n + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    setOverlays((n) => Math.max(0, n - 1));
  };
}

/** Inside a component: keeps an overlay marked as open while `open()` is true (and until the component is disposed). */
export function trackOverlay(open: () => boolean): void {
  createEffect(() => {
    if (!open()) return;
    onCleanup(openOverlay());
  });
}

const NAMES: Record<string, string> = {
  " ": "Space", Escape: "Esc", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
  Del: "Delete", Return: "Enter",
};
const CODE_SYMBOLS: Record<string, string> = {
  Backquote: "`", Comma: ",", Period: ".", Slash: "/", Semicolon: ";", Quote: "'", BracketLeft: "[",
  BracketRight: "]", Backslash: "\\", Minus: "-", Equal: "=",
};

/** Normalises a user-written combo ("ctrl+shift+a") to the canonical token ("Ctrl+Shift+A"). */
function normalizeToken(token: string): string {
  const parts = token.split("+").map((p) => p.trim()).filter(Boolean);
  const key = parts.pop() ?? "";
  const mods = new Set(parts.map((m) => m.toLowerCase()));
  const out: string[] = [];
  if (mods.has("ctrl") || mods.has("cmd") || mods.has("mod")) out.push("Ctrl");
  if (mods.has("alt") || mods.has("option")) out.push("Alt");
  if (mods.has("shift")) out.push("Shift");
  if (mods.has("meta")) out.push("Meta");
  const lower = key.toLowerCase();
  const named: Record<string, string> = { esc: "Esc", escape: "Esc", enter: "Enter", space: "Space", delete: "Delete", del: "Delete", backspace: "Backspace", tab: "Tab", up: "Up", down: "Down", left: "Left", right: "Right", pageup: "PageUp", pagedown: "PageDown", home: "Home", end: "End", plus: "Plus" };
  let k: string;
  if (named[lower]) k = named[lower];
  else if (/^f\d{1,2}$/.test(lower)) k = lower.toUpperCase();
  else if (key.length === 1) k = key.toUpperCase();
  else if (["ctrl", "alt", "shift", "meta"].includes(lower)) k = lower[0].toUpperCase() + lower.slice(1);
  else k = key;
  // a lone modifier token ("Shift") has no "+" part
  if (["Ctrl", "Alt", "Shift", "Meta"].includes(k) && out.length === 0) return k;
  return [...out, k].join("+");
}

type KeyEventLike = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">;

/**
 * Token of a keydown event, in the same canonical form. On macOS only Cmd (`metaKey`) is "Ctrl"; the physical Ctrl
 * key becomes "Meta" there, so it never triggers the Cmd shortcuts. Elsewhere Ctrl is "Ctrl" and the Windows/Super key "Meta".
 */
export function eventToken(e: KeyEventLike, mac: boolean = isMac): string | null {
  if (e.key === "Shift") return "Shift";
  if (e.key === "Control") return mac ? "Meta" : "Ctrl";
  if (e.key === "Alt") return "Alt";
  if (e.key === "Meta") return mac ? "Ctrl" : "Meta";
  let key: string;
  // "+" and "-" are matched by the character, not the physical key: on many layouts (Spanish, German, ...) they are
  // not where a US keyboard has them. "+" is named `Plus` and ignores Shift (Shift is how most layouts type it).
  const plus = e.key === "+";
  if (plus) key = "Plus";
  else if (e.key === "-") key = "-";
  else if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else if (CODE_SYMBOLS[e.code]) key = CODE_SYMBOLS[e.code];
  else key = NAMES[e.key] ?? (e.key.length === 1 ? e.key.toUpperCase() : e.key);
  const mods: string[] = [];
  if (mac ? e.metaKey : e.ctrlKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey && !plus) mods.push("Shift");
  if (mac ? e.ctrlKey : e.metaKey) mods.push("Meta");
  return [...mods, key].join("+");
}

function parse(keys: string): string[] {
  return keys.split(/\s+/).filter(Boolean).map(normalizeToken);
}

/**
 * Registers a shortcut. `keys` may be one string or several alternatives.
 * Re-registering an existing `id` replaces it. Returns the unregister function.
 */
export function register(id: string, keys: string | string[], handler: KeyHandler, opts?: BindingOptions | (() => boolean)): () => void {
  const o: BindingOptions = typeof opts === "function" ? { when: opts } : opts ?? {};
  const list = Array.isArray(keys) ? keys : [keys];
  unregister(id);
  known.set(id, { id, title: o.title, group: o.group, defaults: list });
  entries.push({
    id, defaults: list, title: o.title, group: o.group, sequences: effectiveOf(id, list).map(parse), handler, when: o.when,
    allowInInput: o.allowInInput ?? false, allowInOverlay: o.allowInOverlay ?? false,
  });
  setVersion((v) => v + 1);
  return () => unregister(id);
}

export function unregister(id: string): void {
  const i = entries.findIndex((e) => e.id === id);
  if (i >= 0) {
    entries.splice(i, 1);
    setVersion((v) => v + 1);
  }
}

/** All registered bindings with their effective keys (reactive), for the palette. */
export function bindings(): Binding[] {
  version();
  return entries.map(({ id, defaults, title, group }) => ({ id, keys: effectiveOf(id, defaults), title, group }));
}

/** Effective key alternatives of a binding ("Ctrl+K": the user's keys, else the registered ones), or []. Reactive. */
export function keysFor(id: string): string[] {
  version();
  const e = entries.find((x) => x.id === id);
  return e ? effectiveOf(id, e.defaults) : [];
}

/** Display string of the first shortcut of a binding ("Ctrl+K", or "⌘K" on macOS), or "". Reactive. Use in tooltips. */
export function shortcutLabel(id: string): string {
  const k = keysFor(id)[0];
  return k ? formatKeys(k) : "";
}

/** Platform display form of a key string: "Ctrl+K" stays, macOS shows "⌘K". */
export function formatKeys(keys: string): string {
  if (!isMac) return keys;
  return keys
    .split(" ")
    .map((tok) => tok.replace(/Ctrl\+?/g, "⌘").replace(/Alt\+?/g, "⌥").replace(/Shift\+/g, "⇧"))
    .join(" ");
}

/** Runs a binding by id (what the palette does when the user picks an action). Returns false when unknown or inactive. */
export function runBinding(id: string): boolean {
  const e = entries.find((x) => x.id === id);
  if (!e || (e.when && !e.when())) return false;
  e.handler();
  return true;
}

function isEditable(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || typeof el.tagName !== "string") return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable;
}

let buffer: { token: string; t: number }[] = [];

const MODIFIERS = ["Shift", "Ctrl", "Alt", "Meta"];
const modsOf = (tok: string): string[] => tok.split("+").slice(0, -1);

/**
 * True when a text field has focus and this key sequence would clash with typing or editing there: plain keys
 * (also with Shift) and Ctrl/Cmd chords. Alt chords and modifier-only sequences ("Shift Shift") are not blocked.
 */
export function blockedInInput(seq: readonly string[]): boolean {
  if (seq.every((tok) => MODIFIERS.includes(tok))) return false;
  const mods = seq.flatMap(modsOf);
  if (mods.includes("Ctrl") || mods.includes("Meta")) return true;
  return !mods.includes("Alt");
}

function onKeyDown(e: KeyboardEvent): void {
  if (suspended > 0 || e.repeat) return;
  const token = eventToken(e);
  if (!token) return;
  const now = performance.now();
  buffer = buffer.filter((b) => now - b.t <= SEQ_WINDOW_MS);
  buffer.push({ token, t: now });
  if (buffer.length > 4) buffer.shift();
  const editable = isEditable(e.target);
  const overlay = isOverlayOpen();
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (overlay && !entry.allowInOverlay) continue;
    for (const seq of entry.sequences) {
      if (seq.length > buffer.length) continue;
      const tail = buffer.slice(buffer.length - seq.length);
      if (!seq.every((tok, k) => tok === tail[k].token)) continue;
      if (entry.when && !entry.when()) continue;
      if (editable && !entry.allowInInput && blockedInInput(seq)) continue;
      if (entry.handler(e) === false) continue;
      e.preventDefault();
      buffer = [];
      return;
    }
  }
}

/** Installs the global listener. Called once from `App`. Returns the uninstall function. */
export function installKeymap(): () => void {
  window.addEventListener("keydown", onKeyDown, true);
  return () => window.removeEventListener("keydown", onKeyDown, true);
}

// ---------------------------------------------------------------- capturing a shortcut (Keymap settings page)

/** A modifier key that was just pressed alone: a second press of it within the sequence window is a double tap ("Shift Shift"). */
export interface CaptureTap {
  token: string;
  t: number;
}

export interface CaptureStep {
  /**
   * wait: nothing to decide yet. cancel: Esc. clear: Backspace (the shortcut is removed). commit: `keys` is the new shortcut.
   * Plain Esc and plain Backspace are the only keys that cannot be captured; with a modifier they are normal keys
   * (Shift+Esc). Enter, Delete and Space are normal keys.
   */
  action: "wait" | "cancel" | "clear" | "commit";
  keys?: string;
  tap: CaptureTap | null;
}

/** Keys that are not a shortcut by themselves (dead keys, lock keys, AltGr). */
const CAPTURE_IGNORED = new Set(["Dead", "Unidentified", "Process", "CapsLock", "NumLock", "ScrollLock", "AltGraph", "Fn", "FnLock"]);

/** What a keydown means while the user records a shortcut. Pure: `tap` is the state kept between calls, `now` is in ms. */
export function captureStep(e: KeyEventLike & { repeat?: boolean }, tap: CaptureTap | null, now: number, mac?: boolean): CaptureStep {
  if (e.repeat || CAPTURE_IGNORED.has(e.key)) return { action: "wait", tap };
  const token = eventToken(e, mac);
  if (!token) return { action: "wait", tap };
  if (MODIFIERS.includes(token)) {
    if (tap && tap.token === token && now - tap.t <= SEQ_WINDOW_MS) return { action: "commit", keys: `${token} ${token}`, tap: null };
    return { action: "wait", tap: { token, t: now } };
  }
  if (token === "Esc") return { action: "cancel", tap: null };
  if (token === "Backspace") return { action: "clear", tap: null };
  return { action: "commit", keys: token, tap: null };
}

// ---------------------------------------------------------------- listing (Keymap settings page)

/** Order of the groups on the page; other groups follow alphabetically. */
const GROUP_ORDER = ["Global", "Tool windows", "View", "Log", "Local changes", "Diff"];

/** Rows whose title, group or keys contain every word of `query` (case-insensitive). All of them when the query is empty. */
export function filterBindings<T extends { title?: string; group?: string; keys: string[]; defaults: string[] }>(list: readonly T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...list];
  return list.filter((b) => {
    const hay = [b.title ?? "", b.group ?? "", ...b.keys, ...b.defaults].join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Groups rows for display: groups in `GROUP_ORDER`, rows by title. Rows without a group go to "Other". */
export function groupBindings<T extends { title?: string; group?: string }>(list: readonly T[]): { group: string; items: T[] }[] {
  const map = new Map<string, T[]>();
  for (const b of list) {
    const g = b.group || "Other";
    map.set(g, [...(map.get(g) ?? []), b]);
  }
  const rank = (g: string) => (GROUP_ORDER.includes(g) ? GROUP_ORDER.indexOf(g) : GROUP_ORDER.length);
  return [...map.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([group, items]) => ({ group, items: [...items].sort((a, b) => (a.title ?? "").localeCompare(b.title ?? "")) }));
}
