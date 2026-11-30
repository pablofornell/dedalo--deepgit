/**
 * "The project is loading" indicator. Wrap the work of opening, switching or rescanning a project:
 *
 *   await withProjectBusy("Loading api…", async () => { await api.projectSetActive(id); await refreshSummaries(); });
 *   <Show when={projectBusy()}>{(b) => <span>{b().label}</span>}</Show>
 *
 * `projectBusy()` is null for work that ends within ~150 ms (no flicker) and stays on for at least ~400 ms once shown.
 * The shell draws a thin indeterminate bar, the sidebar a "Loading…" line; both are non-blocking (the UI stays usable).
 * The rules are in `busyCore.ts`.
 */
import { createSignal } from "solid-js";
import { type BusyView, createBusyTracker } from "./busyCore";

const [view, setView] = createSignal<BusyView | null>(null);
const tracker = createBusyTracker(setView);

/** The work in progress to show, or null. */
export const projectBusy = view;

/** Runs `work` and shows `label` while it runs (after the short delay). Resolves and rejects like `work`. */
export async function withProjectBusy<T>(label: string, work: () => Promise<T>): Promise<T> {
  const end = tracker.begin(label);
  try {
    return await work();
  } finally {
    end();
  }
}
