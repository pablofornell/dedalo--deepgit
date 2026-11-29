/**
 * Which "work in progress" label the UI shows while a project opens, switches or rescans (pure: no Solid, the timers are
 * injected so the tests run on a fake clock).
 *
 * Work that ends before `delayMs` shows nothing, so a fast switch does not flash a bar. Once shown, the indicator stays
 * at least `minShownMs`, so it does not blink either. With several jobs running the label of the newest one is shown.
 */

export const BUSY_DELAY_MS = 150;
export const BUSY_MIN_SHOWN_MS = 400;

export interface BusyView {
  label: string;
}

export interface BusyTimers {
  set: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
  now: () => number;
}

export const realTimers: BusyTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

export interface BusyTracker {
  /** Starts a job. Returns the function that ends it (calling it twice does nothing). */
  begin(label: string): () => void;
}

export function createBusyTracker(
  onChange: (view: BusyView | null) => void,
  delayMs: number = BUSY_DELAY_MS,
  minShownMs: number = BUSY_MIN_SHOWN_MS,
  timers: BusyTimers = realTimers,
): BusyTracker {
  let seq = 0;
  let jobs: { id: number; label: string }[] = [];
  let shownAt: number | null = null;
  let shownLabel: string | null = null;
  let timer: unknown;
  let hideTimer: unknown;

  const emit = () => {
    const label = jobs.length > 0 ? jobs[jobs.length - 1].label : null;
    if (label === shownLabel) return;
    shownLabel = label;
    onChange(label === null ? null : { label });
  };

  const show = () => {
    timer = undefined;
    if (jobs.length === 0) return;
    shownAt = timers.now();
    emit();
  };

  const hide = () => {
    hideTimer = undefined;
    if (jobs.length > 0) return;
    shownAt = null;
    emit();
  };

  return {
    begin(label) {
      const id = ++seq;
      jobs.push({ id, label });
      if (hideTimer !== undefined) {
        // work again while the last bar waits for its minimum time: it simply goes on
        timers.clear(hideTimer);
        hideTimer = undefined;
      }
      if (shownAt !== null) emit();
      else if (timer === undefined) timer = timers.set(show, delayMs);
      return () => {
        if (!jobs.some((j) => j.id === id)) return;
        jobs = jobs.filter((j) => j.id !== id);
        if (jobs.length > 0) {
          if (shownAt !== null) emit();
          return;
        }
        if (timer !== undefined) {
          timers.clear(timer);
          timer = undefined;
        }
        if (shownAt === null) return;
        const left = minShownMs - (timers.now() - shownAt);
        if (left > 0) hideTimer = timers.set(hide, left);
        else hide();
      };
    },
  };
}
