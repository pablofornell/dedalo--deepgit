/**
 * Keymap: every keyboard shortcut of the app, with its keys, and a way to change them. Changes apply at once and are
 * kept in the keymap overrides (`state/keymap.ts`); the defaults stay in the code that registers each binding.
 *
 * Click a shortcut to change it: the row asks for keys ("Press keys…") and the next key combination is taken.
 * Esc cancels. Backspace removes the shortcut. Enter, Delete and Space are normal keys. Press a modifier twice for a
 * double tap ("Shift Shift"). If the keys are already used by another action, the row says which and offers to replace it.
 * While the row listens the keymap is suspended, so the keys do not run their actions.
 */
import { type JSX, For, Show, batch, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import { Button, IconButton, Kbd, SearchField } from "../../../components/ui";
import {
  type CaptureTap, assignKeys, bindingInfos, captureStep, filterBindings, findConflicts, formatKeys, groupBindings, normalizeKeys, resetAllBindingKeys,
  resetBindingKeys, setBindingKeys, suspendKeymap,
} from "../../../state/keymap";
import { registerSettingsSection } from "../registry";
import { Section } from "../widgets";

/** The shortcut being recorded: `index` is its place in the row, or null for a new alternative. */
interface Target {
  id: string;
  index: number | null;
}

/** A recorded shortcut that waits for the user: it is used by other actions (`conflicts`), or already set on this one. */
interface Pending extends Target {
  keys: string;
  conflicts: string[];
}

/** The row's first control, to give the focus back to after an edit. */
function focusRow(id: string): void {
  setTimeout(() => {
    const row = [...document.querySelectorAll<HTMLElement>("[data-binding]")].find((r) => r.dataset.binding === id);
    row?.querySelector<HTMLElement>(".dg-keymap-edit, .dg-keymap-none")?.focus();
  }, 0);
}

function KeymapSection(): JSX.Element {
  const [query, setQuery] = createSignal("");
  const [target, setTarget] = createSignal<Target | null>(null);
  const [pending, setPending] = createSignal<Pending | null>(null);

  const titled = () => bindingInfos().filter((b) => b.title);
  const infoOf = (id: string) => bindingInfos().find((b) => b.id === id);
  /** Groups of row ids. Compared by content, so the rows are kept while the keys change. */
  const groups = createMemo(
    () => groupBindings(filterBindings(titled(), query())).map((g) => ({ group: g.group, ids: g.items.map((b) => b.id) })),
    [],
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  const changed = () => titled().filter((b) => b.modified).length;

  const start = (t: Target) => batch(() => {
    setPending(null);
    setTarget(t);
  });

  /** A shortcut was recorded: set it, or ask when it is already used. */
  const commit = (t: Target, keys: string) => {
    const infos = untrack(bindingInfos);
    const mine = infos.find((b) => b.id === t.id);
    const norm = normalizeKeys(keys);
    const own = mine?.keys.map(normalizeKeys) ?? [];
    batch(() => {
      setTarget(null);
      if (t.index !== null && own[t.index] === norm) return;
      const conflicts = findConflicts(infos.filter((b) => b.title), t.id, norm);
      if (own.includes(norm) || conflicts.length > 0) setPending({ ...t, keys: norm, conflicts });
      else assignKeys(t.id, t.index, norm);
    });
    if (!untrack(pending)) focusRow(t.id);
  };

  // While a shortcut is being recorded: the keymap is suspended and every key goes to `captureStep`.
  createEffect(() => {
    const t = target();
    if (!t) return;
    const resume = suspendKeymap();
    let tap: CaptureTap | null = null;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      const step = captureStep(e, tap, performance.now());
      tap = step.tap;
      if (step.action === "wait") return;
      if (step.action === "commit") return commit(t, step.keys!);
      if (step.action === "clear" && t.index !== null) {
        const keys = untrack(() => infoOf(t.id)?.keys ?? []);
        setBindingKeys(t.id, keys.filter((_, i) => i !== t.index));
      }
      setTarget(null);
      focusRow(t.id);
    };
    // a click anywhere else, or leaving the window, ends the recording
    const onPointer = (e: PointerEvent) => {
      if (!(e.target as Element | null)?.closest?.(".dg-keymap-capture")) setTarget(null);
    };
    const onBlur = () => setTarget(null);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("blur", onBlur);
    onCleanup(() => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("blur", onBlur);
      resume();
      // the key that ended the recording is still down: its key-up must not click the button that gets the focus back
      const swallow = (e: KeyboardEvent) => {
        e.preventDefault();
        e.stopPropagation();
      };
      window.addEventListener("keyup", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("keyup", swallow, true), 400);
    });
  });

  const replace = (p: Pending) => {
    assignKeys(p.id, p.index, p.keys, p.conflicts);
    setPending(null);
    focusRow(p.id);
  };
  const dismiss = (p: Pending) => {
    setPending(null);
    focusRow(p.id);
  };

  function Row(props: { id: string }): JSX.Element {
    return (
      <Show when={infoOf(props.id)}>
        {(b) => {
          const capturing = () => target()?.id === props.id;
          const here = (index: number | null) => capturing() && target()!.index === index;
          const notice = () => (pending()?.id === props.id ? pending() : null);
          const capture = () => (
            <span class="dg-keymap-capture" tabindex="-1" role="status" ref={(el) => queueMicrotask(() => el.focus())}>
              Press keys…
            </span>
          );
          return (
            <div class="dg-settings-row dg-keymap-row" classList={{ "is-modified": b().modified, "is-capturing": capturing() }} data-binding={props.id} role="group" aria-label={b().title}>
              <div class="dg-keymap-name">
                <span class="dg-ellipsis">{b().title}</span>
                <Show when={b().modified}>
                  <span class="dg-keymap-dot" role="img" aria-label="Changed from the default" title="Changed from the default" />
                </Show>
              </div>
              <div class="dg-keymap-keys">
                <For each={b().keys}>
                  {(k, i) => (
                    <Show when={!here(i())} fallback={capture()}>
                      <span class="dg-keymap-chip">
                        <button type="button" class="dg-keymap-edit" aria-label={`Change ${k}`} title="Change this shortcut" onClick={() => start({ id: props.id, index: i() })}>
                          <Kbd keys={formatKeys(k)} />
                        </button>
                        <IconButton class="dg-keymap-hover" icon="close" size="small" iconSize={10} label={`Remove ${k}`} onClick={() => setBindingKeys(props.id, b().keys.filter((_, j) => j !== i()))} />
                      </span>
                    </Show>
                  )}
                </For>
                <Show when={here(null)}>{capture()}</Show>
                <Show when={b().keys.length === 0 && !here(null)}>
                  <button type="button" class="dg-keymap-none" title="Set a shortcut" onClick={() => start({ id: props.id, index: null })}>
                    Not assigned
                  </button>
                </Show>
                <Show when={b().keys.length > 0 && !here(null)}>
                  <IconButton class="dg-keymap-hover" icon="plus" size="small" label="Add another shortcut" onClick={() => start({ id: props.id, index: null })} />
                </Show>
                <IconButton
                  class={b().modified ? "dg-keymap-reset" : "dg-keymap-reset is-hidden"}
                  icon="undo"
                  size="small"
                  label={`Back to the default (${b().defaults.length > 0 ? b().defaults.map(formatKeys).join(", ") : "no shortcut"})`}
                  tabindex={b().modified ? 0 : -1}
                  onClick={() => resetBindingKeys(props.id)}
                />
              </div>
              <Show when={notice()}>
                {(p) => (
                  <div
                    class="dg-keymap-notice"
                    role="alert"
                    onKeyDown={(e) => {
                      if (e.key !== "Escape") return;
                      e.preventDefault();
                      e.stopPropagation();
                      dismiss(p());
                    }}
                  >
                    <span class="dg-keymap-notice-text">
                      <Kbd keys={formatKeys(p().keys)} />
                      <Show when={p().conflicts.length > 0} fallback={<span>is already set for this action.</span>}>
                        <span>
                          is already used by{" "}
                          {p().conflicts.map((c) => `${infoOf(c)?.title ?? c} (${infoOf(c)?.group ?? "Other"})`).join(", ")}.
                        </span>
                      </Show>
                    </span>
                    <span class="dg-keymap-notice-actions">
                      <Show when={p().conflicts.length > 0}>
                        <Button size="small" variant="primary" ref={(el) => queueMicrotask(() => el.focus())} onClick={() => replace(p())}>
                          Replace
                        </Button>
                      </Show>
                      <Button size="small" ref={(el) => p().conflicts.length === 0 && queueMicrotask(() => el.focus())} onClick={() => dismiss(p())}>
                        {p().conflicts.length > 0 ? "Cancel" : "OK"}
                      </Button>
                    </span>
                  </div>
                )}
              </Show>
            </div>
          );
        }}
      </Show>
    );
  }

  return (
    <>
      <div class="dg-keymap-bar">
        <SearchField size="filter" placeholder="Search by action or keys" aria-label="Search shortcuts" value={query()} onInput={setQuery} />
        <span class="dg-settings-row-hint">
          Click a shortcut to change it, then press the new keys. Esc cancels, Backspace removes it.
          <Show when={changed() > 0}>{` ${changed()} changed.`}</Show>
          <Show when={!bindingInfos().some((b) => b.group === "Diff")}> The diff viewer shortcuts are listed after the first diff is opened.</Show>
        </span>
      </div>
      <For each={groups()} fallback={
        <div class="dg-keymap-empty">
          <span>No shortcut matches “{query()}”.</span>
          <Button size="small" variant="ghost" onClick={() => setQuery("")}>Clear search</Button>
        </div>
      }>
        {(g) => (
          <Section title={g.group}>
            <For each={g.ids}>{(id) => <Row id={id} />}</For>
          </Section>
        )}
      </For>
    </>
  );
}

registerSettingsSection({
  id: "keymap",
  title: "Keymap",
  order: 50,
  icon: "keyboard",
  keywords: ["keyboard", "shortcut", "shortcuts", "keys", "hotkey", "keybinding", "binding", "chord"],
  component: KeymapSection,
  reset: resetAllBindingKeys,
});
