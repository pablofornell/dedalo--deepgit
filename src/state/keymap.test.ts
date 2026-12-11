// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A minimal window/navigator so keymap.ts can run under node.
type Listener = (e: unknown) => void;
const listeners: Listener[] = [];
beforeEach(() => {
  listeners.length = 0;
  vi.stubGlobal("window", { addEventListener: (_: string, l: Listener) => listeners.push(l), removeEventListener: () => {} });
  vi.stubGlobal("navigator", { platform: "Linux" });
});
afterEach(() => vi.unstubAllGlobals());

function key(init: { key: string; code?: string; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; target?: unknown }) {
  let prevented = false;
  const e = { repeat: false, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, code: "", target: { tagName: "DIV", isContentEditable: false }, ...init, preventDefault: () => { prevented = true; } };
  listeners.forEach((l) => l(e));
  return prevented;
}

describe("keymap", () => {
  it("matches chords, Alt+digit and the backtick chord", async () => {
    vi.resetModules();
    const km = await import("./keymap");
    km.installKeymap();
    const hits: string[] = [];
    km.register("a", "Ctrl+K", () => void hits.push("palette"));
    km.register("b", "Alt+9", () => void hits.push("console"));
    km.register("c", "Ctrl+Shift+`", () => void hits.push("branch"));
    expect(key({ key: "k", code: "KeyK", ctrlKey: true })).toBe(true);
    key({ key: "9", code: "Digit9", altKey: true });
    key({ key: "~", code: "Backquote", ctrlKey: true, shiftKey: true });
    expect(hits).toEqual(["palette", "console", "branch"]);
  });

  it("detects Shift Shift within 300 ms but not Shift+letter typing", async () => {
    vi.resetModules();
    const km = await import("./keymap");
    km.installKeymap();
    let n = 0;
    km.register("p", "Shift Shift", () => void n++);
    key({ key: "Shift", code: "ShiftLeft", shiftKey: true });
    key({ key: "A", code: "KeyA", shiftKey: true });
    key({ key: "Shift", code: "ShiftLeft", shiftKey: true });
    expect(n).toBe(0);
    key({ key: "Shift", code: "ShiftLeft", shiftKey: true });
    expect(n).toBe(1);
  });

  it("skips plain keys inside text fields and honours `when`", async () => {
    vi.resetModules();
    const km = await import("./keymap");
    km.installKeymap();
    let plain = 0;
    let gated = 0;
    km.register("space", "Space", () => void plain++);
    km.register("gated", "Alt+1", () => void gated++, () => false);
    key({ key: " ", code: "Space", target: { tagName: "INPUT", isContentEditable: false } });
    key({ key: "1", code: "Digit1", altKey: true });
    expect(plain).toBe(0);
    expect(gated).toBe(0);
    key({ key: " ", code: "Space" });
    expect(plain).toBe(1);
  });

  it("lists bindings and replaces on re-register", async () => {
    vi.resetModules();
    const km = await import("./keymap");
    km.register("x", "F7", () => {}, { title: "Next change", group: "Diff" });
    km.register("x", "Shift+F7", () => {}, { title: "Previous change", group: "Diff" });
    expect(km.bindings()).toEqual([{ id: "x", keys: ["Shift+F7"], title: "Previous change", group: "Diff" }]);
    expect(km.keysFor("x")).toEqual(["Shift+F7"]);
  });

  it("stays quiet while an overlay is open unless the binding opts in", async () => {
    vi.resetModules();
    const km = await import("./keymap");
    km.installKeymap();
    const hits: string[] = [];
    km.register("plain", "Space", () => void hits.push("plain"));
    km.register("chord", "Ctrl+K", () => void hits.push("chord"));
    km.register("open", "Alt+9", () => void hits.push("opt-in"), { allowInOverlay: true });
    expect(km.isOverlayOpen()).toBe(false);
    const release = km.openOverlay();
    const release2 = km.openOverlay();
    expect(km.isOverlayOpen()).toBe(true);
    expect(key({ key: " ", code: "Space" })).toBe(false);
    expect(key({ key: "k", code: "KeyK", ctrlKey: true })).toBe(false);
    key({ key: "9", code: "Digit9", altKey: true });
    expect(hits).toEqual(["opt-in"]);
    release();
    release(); // idempotent
    expect(km.isOverlayOpen()).toBe(true);
    release2();
    expect(km.isOverlayOpen()).toBe(false);
    expect(key({ key: " ", code: "Space" })).toBe(true);
    expect(hits).toEqual(["opt-in", "plain"]);
  });

  it("blocks Ctrl chords in text fields unless allowInInput, but not Alt chords", async () => {
    vi.resetModules();
    const km = await import("./keymap");
    km.installKeymap();
    const hits: string[] = [];
    km.register("sel", "Ctrl+A", () => void hits.push("selectAll"));
    km.register("commit", "Ctrl+Enter", () => void hits.push("commit"), { allowInInput: true });
    km.register("alt", "Alt+1", () => void hits.push("alt"));
    const input = { tagName: "TEXTAREA", isContentEditable: false };
    key({ key: "a", code: "KeyA", ctrlKey: true, target: input });
    key({ key: "Enter", code: "Enter", ctrlKey: true, target: input });
    key({ key: "1", code: "Digit1", altKey: true, target: input });
    expect(hits).toEqual(["commit", "alt"]);
    key({ key: "a", code: "KeyA", ctrlKey: true });
    expect(hits).toEqual(["commit", "alt", "selectAll"]);
  });

  it("blockedInInput: plain and Ctrl/Meta sequences yes, Alt chords and modifier taps no", async () => {
    vi.resetModules();
    const { blockedInInput } = await import("./keymap");
    expect(blockedInInput(["Space"])).toBe(true);
    expect(blockedInInput(["Shift+F7"])).toBe(true);
    expect(blockedInInput(["Ctrl+K"])).toBe(true);
    expect(blockedInInput(["Ctrl+Alt+N"])).toBe(true);
    expect(blockedInInput(["Alt+Left"])).toBe(false);
    expect(blockedInInput(["Shift", "Shift"])).toBe(false);
  });

  it("matches the zoom keys by character: Ctrl+=, Ctrl++ (numpad too), Ctrl+- on any layout, Ctrl+0, also in text fields", async () => {
    vi.resetModules();
    const km = await import("./keymap");
    km.installKeymap();
    const hits: string[] = [];
    const opts = { allowInInput: true, allowInOverlay: true };
    km.register("in", ["Ctrl+=", "Ctrl+Plus", "Ctrl+Shift+="], () => void hits.push("in"), opts);
    km.register("out", ["Ctrl+-"], () => void hits.push("out"), opts);
    km.register("reset", ["Ctrl+0"], () => void hits.push("reset"), opts);
    const input = { tagName: "INPUT", isContentEditable: false };
    key({ key: "=", code: "Equal", ctrlKey: true }); // US: Ctrl+=
    key({ key: "+", code: "Equal", ctrlKey: true, shiftKey: true }); // US: Ctrl+Shift+=
    key({ key: "+", code: "BracketRight", ctrlKey: true }); // Spanish: the + key
    key({ key: "+", code: "NumpadAdd", ctrlKey: true }); // numpad +
    key({ key: "-", code: "Minus", ctrlKey: true }); // US
    key({ key: "-", code: "Slash", ctrlKey: true }); // Spanish: the - key is where US has /
    key({ key: "-", code: "NumpadSubtract", ctrlKey: true });
    key({ key: "0", code: "Digit0", ctrlKey: true, target: input });
    key({ key: "0", code: "Numpad0", ctrlKey: true });
    key({ key: "-", code: "Minus", ctrlKey: true, target: input });
    expect(hits).toEqual(["in", "in", "in", "in", "out", "out", "out", "reset", "reset", "out"]);
    const release = km.openOverlay();
    key({ key: "0", code: "Digit0", ctrlKey: true });
    release();
    expect(hits.at(-1)).toBe("reset");
  });

  it("maps only Cmd to Ctrl on macOS, Ctrl stays Ctrl elsewhere", async () => {
    vi.resetModules();
    const { eventToken } = await import("./keymap");
    const k = { key: "k", code: "KeyK", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false };
    expect(eventToken({ ...k, metaKey: true }, true)).toBe("Ctrl+K");
    expect(eventToken({ ...k, ctrlKey: true }, true)).toBe("Meta+K"); // physical Ctrl on a Mac is not Cmd
    expect(eventToken({ ...k, ctrlKey: true }, false)).toBe("Ctrl+K");
    expect(eventToken({ ...k, metaKey: true }, false)).toBe("Meta+K");
    expect(eventToken({ ...k, key: "Meta", code: "MetaLeft", metaKey: true }, true)).toBe("Ctrl");
    expect(eventToken({ ...k, key: "Control", code: "ControlLeft", ctrlKey: true }, false)).toBe("Ctrl");
  });

  // ---------------------------------------------------------------- user overrides

  it("normalises, cleans and compares key lists", async () => {
    vi.resetModules();
    const km = await import("./keymap");
    expect(km.normalizeKeys("ctrl+shift+k")).toBe("Ctrl+Shift+K");
    expect(km.normalizeKeys("shift  shift")).toBe("Shift Shift");
    expect(km.normalizeKeys("")).toBe("");
    expect(km.cleanKeys(["alt+1", "Alt+1", " ", "ctrl+plus"])).toEqual(["Alt+1", "Ctrl+Plus"]);
    expect(km.sameKeys(["ctrl+k"], ["Ctrl+K"])).toBe(true);
    expect(km.sameKeys(["Ctrl+K", "F2"], ["F2", "Ctrl+K"])).toBe(false);
    expect(km.sameKeys([], [])).toBe(true);
  });

  it("reads stored overrides defensively", async () => {
    vi.resetModules();
    const { sanitizeOverrides } = await import("./keymap");
    expect(sanitizeOverrides(null)).toEqual({});
    expect(sanitizeOverrides([1, 2])).toEqual({});
    expect(sanitizeOverrides("x")).toEqual({});
    expect(sanitizeOverrides({ a: ["ctrl+j", 4, "Ctrl+J"], b: [], c: "Ctrl+K", d: null })).toEqual({ a: ["Ctrl+J"], b: [] });
  });

  it("merges: an override wins, also an empty one; an override equal to the defaults is dropped", async () => {
    vi.resetModules();
    const { mergeKeys, withKeys, placeKeys } = await import("./keymap");
    expect(mergeKeys(["Ctrl+K"], undefined)).toEqual(["Ctrl+K"]);
    expect(mergeKeys(["Ctrl+K"], ["F1"])).toEqual(["F1"]);
    expect(mergeKeys(["Ctrl+K"], [])).toEqual([]);
    expect(withKeys({}, "a", ["f1"], ["Ctrl+K"])).toEqual({ a: ["F1"] });
    expect(withKeys({ a: ["F1"] }, "a", ["ctrl+k"], ["Ctrl+K"])).toEqual({});
    expect(withKeys({ a: ["F1"] }, "a", [], ["Ctrl+K"])).toEqual({ a: [] });
    expect(withKeys({ b: ["F2"] }, "a", [], [])).toEqual({ b: ["F2"] });
    expect(placeKeys(["A", "B"], 1, "C")).toEqual(["A", "C"]);
    expect(placeKeys(["A", "B"], null, "C")).toEqual(["A", "B", "C"]);
    expect(placeKeys(["A", "B"], 1, "A")).toEqual(["A"]);
    expect(placeKeys([], 3, "C")).toEqual(["C"]);
  });

  it("finds the other bindings that use a shortcut", async () => {
    vi.resetModules();
    const { findConflicts } = await import("./keymap");
    const rows = [
      { id: "a", keys: ["Ctrl+K", "Shift Shift"] },
      { id: "b", keys: ["Ctrl+Shift+K"] },
      { id: "c", keys: ["Ctrl+K"] },
      { id: "d", keys: [] },
    ];
    expect(findConflicts(rows, "b", "ctrl+k")).toEqual(["a", "c"]);
    expect(findConflicts(rows, "a", "Ctrl+K")).toEqual(["c"]);
    expect(findConflicts(rows, "d", "Shift Shift")).toEqual(["a"]);
    expect(findConflicts(rows, "d", "Shift")).toEqual([]);
    expect(findConflicts(rows, "d", "")).toEqual([]);
  });

  it("dispatches, labels and lists with the user's keys", async () => {
    vi.resetModules();
    const km = await import("./keymap");
    km.installKeymap();
    const hits: string[] = [];
    km.register("a", ["Ctrl+K", "Ctrl+Alt+K"], () => void hits.push("a"), { title: "Do A", group: "Global" });
    key({ key: "k", code: "KeyK", ctrlKey: true });
    expect(hits).toEqual(["a"]);

    km.setBindingKeys("a", ["Ctrl+J"]);
    expect(km.keysFor("a")).toEqual(["Ctrl+J"]);
    expect(km.shortcutLabel("a")).toBe("Ctrl+J");
    expect(km.bindings()[0].keys).toEqual(["Ctrl+J"]);
    key({ key: "k", code: "KeyK", ctrlKey: true });
    key({ key: "k", code: "KeyK", ctrlKey: true, altKey: true });
    expect(hits).toEqual(["a"]);
    key({ key: "j", code: "KeyJ", ctrlKey: true });
    expect(hits).toEqual(["a", "a"]);

    const info = km.bindingInfos()[0];
    expect(info).toEqual({ id: "a", title: "Do A", group: "Global", defaults: ["Ctrl+K", "Ctrl+Alt+K"], keys: ["Ctrl+J"], modified: true });

    km.setBindingKeys("a", []); // unbound
    expect(km.keysFor("a")).toEqual([]);
    expect(km.shortcutLabel("a")).toBe("");
    key({ key: "j", code: "KeyJ", ctrlKey: true });
    expect(hits).toEqual(["a", "a"]);
    expect(km.bindingInfos()[0].modified).toBe(true);

    km.resetBindingKeys("a");
    expect(km.keysFor("a")).toEqual(["Ctrl+K", "Ctrl+Alt+K"]);
    expect(km.bindingInfos()[0].modified).toBe(false);
    key({ key: "k", code: "KeyK", ctrlKey: true });
    expect(hits).toEqual(["a", "a", "a"]);

    // setting the defaults again is not a change
    km.setBindingKeys("a", ["ctrl+k", "ctrl+alt+k"]);
    expect(km.bindingInfos()[0].modified).toBe(false);
  });

  it("keeps a binding in the list after its feature unregisters, and applies the override when it registers again", async () => {
    vi.resetModules();
    const km = await import("./keymap");
    km.installKeymap();
    const off = km.register("lazy", "F7", () => {}, { title: "Lazy", group: "Diff" });
    off();
    expect(km.bindings()).toEqual([]);
    expect(km.bindingInfos().map((b) => b.id)).toEqual(["lazy"]);
    km.setBindingKeys("lazy", ["F8"]);
    let n = 0;
    km.register("lazy", "F7", () => void n++, { title: "Lazy", group: "Diff" });
    key({ key: "F7", code: "F7" });
    expect(n).toBe(0);
    key({ key: "F8", code: "F8" });
    expect(n).toBe(1);
    expect(km.bindingInfos()).toHaveLength(1);
  });

  it("assigns a shortcut at an index or as an alternative, and can take it from other bindings", async () => {
    vi.resetModules();
    const km = await import("./keymap");
    km.register("a", ["F1", "F2"], () => {}, { title: "A" });
    km.register("b", "F3", () => {}, { title: "B" });
    km.register("c", [], () => {}, { title: "C" });
    km.assignKeys("a", 1, "shift+f9");
    expect(km.keysFor("a")).toEqual(["F1", "Shift+F9"]);
    km.assignKeys("c", null, "ctrl+q");
    km.assignKeys("c", null, "F5");
    expect(km.keysFor("c")).toEqual(["Ctrl+Q", "F5"]);
    // replace: B takes F1 away from A (B keeps its own key)
    km.assignKeys("b", null, "F1", ["a"]);
    expect(km.keysFor("a")).toEqual(["Shift+F9"]);
    expect(km.keysFor("b")).toEqual(["F3", "F1"]);
    // taking the last key leaves the other binding unbound
    km.assignKeys("c", 0, "F3", ["b"]);
    expect(km.keysFor("b")).toEqual(["F1"]);
    km.assignKeys("a", 0, "F1", ["b"]);
    expect(km.keysFor("b")).toEqual([]);
    expect(km.bindingInfos().find((b) => b.id === "b")?.modified).toBe(true);
    km.resetAllBindingKeys();
    expect(km.bindingInfos().every((b) => !b.modified)).toBe(true);
    expect(km.keysFor("a")).toEqual(["F1", "F2"]);
    km.assignKeys("a", null, "  "); // nothing to assign
    expect(km.keysFor("a")).toEqual(["F1", "F2"]);
  });

  it("saves the overrides and reads them again on the next start", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    vi.resetModules();
    let km = await import("./keymap");
    km.register("a", "F1", () => {}, { title: "A" });
    km.setBindingKeys("a", ["F2", "Ctrl+Q"]);
    expect(JSON.parse(store.get("deepgit.ui.keymap")!)).toEqual({ a: ["F2", "Ctrl+Q"] });

    vi.resetModules();
    km = await import("./keymap");
    km.register("a", "F1", () => {}, { title: "A" });
    expect(km.keysFor("a")).toEqual(["F2", "Ctrl+Q"]);
    km.resetAllBindingKeys();
    expect(store.has("deepgit.ui.keymap")).toBe(false);

    store.set("deepgit.ui.keymap", "{ broken");
    vi.resetModules();
    km = await import("./keymap");
    km.register("a", "F1", () => {}, { title: "A" });
    expect(km.keysFor("a")).toEqual(["F1"]);
  });

  it("does not run any binding while suspended", async () => {
    vi.resetModules();
    const km = await import("./keymap");
    km.installKeymap();
    let n = 0;
    km.register("a", "Alt+1", () => void n++, { allowInOverlay: true });
    const resume = km.suspendKeymap();
    const resume2 = km.suspendKeymap();
    expect(key({ key: "1", code: "Digit1", altKey: true })).toBe(false);
    resume();
    resume(); // idempotent
    expect(key({ key: "1", code: "Digit1", altKey: true })).toBe(false);
    resume2();
    expect(key({ key: "1", code: "Digit1", altKey: true })).toBe(true);
    expect(n).toBe(1);
  });

  // ---------------------------------------------------------------- capturing a shortcut

  describe("captureStep", () => {
    const ev = (init: { key: string; code?: string; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; metaKey?: boolean; repeat?: boolean }) =>
      ({ code: "", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...init });

    it("commits chords and plain keys in the canonical form", async () => {
      vi.resetModules();
      const { captureStep } = await import("./keymap");
      expect(captureStep(ev({ key: "k", code: "KeyK", ctrlKey: true, shiftKey: true }), null, 0, false)).toEqual({ action: "commit", keys: "Ctrl+Shift+K", tap: null });
      expect(captureStep(ev({ key: "F7", code: "F7" }), null, 0, false).keys).toBe("F7");
      expect(captureStep(ev({ key: "Enter", code: "Enter" }), null, 0, false).keys).toBe("Enter");
      expect(captureStep(ev({ key: "Delete", code: "Delete" }), null, 0, false).keys).toBe("Delete");
      expect(captureStep(ev({ key: " ", code: "Space" }), null, 0, false).keys).toBe("Space");
      expect(captureStep(ev({ key: "ArrowLeft", code: "ArrowLeft", altKey: true }), null, 0, false).keys).toBe("Alt+Left");
      expect(captureStep(ev({ key: "+", code: "Equal", ctrlKey: true, shiftKey: true }), null, 0, false).keys).toBe("Ctrl+Plus");
    });

    it("Esc cancels and Backspace clears, but only without a modifier", async () => {
      vi.resetModules();
      const { captureStep } = await import("./keymap");
      expect(captureStep(ev({ key: "Escape", code: "Escape" }), null, 0, false).action).toBe("cancel");
      expect(captureStep(ev({ key: "Backspace", code: "Backspace" }), null, 0, false).action).toBe("clear");
      expect(captureStep(ev({ key: "Escape", code: "Escape", shiftKey: true }), null, 0, false)).toEqual({ action: "commit", keys: "Shift+Esc", tap: null });
      expect(captureStep(ev({ key: "Backspace", code: "Backspace", ctrlKey: true }), null, 0, false).keys).toBe("Ctrl+Backspace");
    });

    it("waits on a lone modifier, which then may be a chord or a double tap", async () => {
      vi.resetModules();
      const { captureStep } = await import("./keymap");
      const shift = ev({ key: "Shift", code: "ShiftLeft", shiftKey: true });
      const first = captureStep(shift, null, 100, false);
      expect(first).toEqual({ action: "wait", tap: { token: "Shift", t: 100 } });
      // the chord that follows is a normal commit
      expect(captureStep(ev({ key: "A", code: "KeyA", shiftKey: true }), first.tap, 150, false)).toEqual({ action: "commit", keys: "Shift+A", tap: null });
      // the same modifier again in time: double tap
      expect(captureStep(shift, first.tap, 350, false)).toEqual({ action: "commit", keys: "Shift Shift", tap: null });
      // too late, or another modifier: starts again
      expect(captureStep(shift, first.tap, 401, false).action).toBe("wait");
      expect(captureStep(ev({ key: "Control", code: "ControlLeft", ctrlKey: true }), first.tap, 150, false).tap).toEqual({ token: "Ctrl", t: 150 });
    });

    it("ignores key repeat, dead keys and lock keys", async () => {
      vi.resetModules();
      const { captureStep } = await import("./keymap");
      const tap = { token: "Shift", t: 1 };
      expect(captureStep(ev({ key: "Shift", shiftKey: true, repeat: true }), tap, 2, false)).toEqual({ action: "wait", tap });
      expect(captureStep(ev({ key: "Dead", code: "Quote" }), null, 2, false).action).toBe("wait");
      expect(captureStep(ev({ key: "CapsLock", code: "CapsLock" }), null, 2, false).action).toBe("wait");
      expect(captureStep(ev({ key: "AltGraph", code: "AltRight", altKey: true }), null, 2, false).action).toBe("wait");
    });

    it("a captured shortcut matches the event that produced it", async () => {
      vi.resetModules();
      const km = await import("./keymap");
      const e = ev({ key: "`", code: "Backquote", ctrlKey: true, shiftKey: true });
      const step = km.captureStep(e, null, 0, false);
      expect(km.normalizeKeys(step.keys!)).toBe(step.keys);
      expect(km.eventToken(e, false)).toBe(step.keys);
    });
  });

  // ---------------------------------------------------------------- the page's list

  it("filters rows by title, group and keys, and groups them in a fixed order", async () => {
    vi.resetModules();
    const { filterBindings, groupBindings } = await import("./keymap");
    const rows = [
      { id: "1", title: "Next change", group: "Diff", defaults: ["F7"], keys: ["F7"] },
      { id: "2", title: "Fetch all repositories", group: "Global", defaults: ["Ctrl+T"], keys: ["Ctrl+Alt+T"] },
      { id: "3", title: "Copy the hash", group: "Log", defaults: ["Ctrl+Shift+C"], keys: [] },
      { id: "4", title: "Zeta", group: "Zed", defaults: [], keys: [] },
      { id: "5", title: "Alpha", defaults: [], keys: [] },
      { id: "6", title: "Settings", group: "Global", defaults: ["Ctrl+,"], keys: ["Ctrl+,"] },
    ];
    expect(filterBindings(rows, "").length).toBe(6);
    expect(filterBindings(rows, "  ").length).toBe(6);
    expect(filterBindings(rows, "FETCH").map((r) => r.id)).toEqual(["2"]);
    expect(filterBindings(rows, "ctrl+alt+t").map((r) => r.id)).toEqual(["2"]);
    expect(filterBindings(rows, "ctrl+shift+c").map((r) => r.id)).toEqual(["3"]); // matches the default too
    expect(filterBindings(rows, "diff f7").map((r) => r.id)).toEqual(["1"]);
    expect(filterBindings(rows, "nothing like this")).toEqual([]);
    const groups = groupBindings(rows);
    expect(groups.map((g) => g.group)).toEqual(["Global", "Log", "Diff", "Other", "Zed"]); // known groups first, then A-Z
    expect(groups[0].items.map((r) => r.title)).toEqual(["Fetch all repositories", "Settings"]);
  });
});
