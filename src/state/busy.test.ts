import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUSY_DELAY_MS, BUSY_MIN_SHOWN_MS, createBusyTracker, type BusyView } from "./busyCore";

function setup() {
  const seen: (BusyView | null)[] = [];
  const tracker = createBusyTracker((v) => seen.push(v));
  return { seen, tracker };
}

describe("busy tracker", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("shows nothing for work that ends before the delay", () => {
    const { seen, tracker } = setup();
    const end = tracker.begin("Loading project…");
    vi.advanceTimersByTime(BUSY_DELAY_MS - 10);
    end();
    vi.advanceTimersByTime(5000);
    expect(seen).toEqual([]);
  });

  it("shows the label after the delay and hides at the end", () => {
    const { seen, tracker } = setup();
    const end = tracker.begin("Loading project…");
    vi.advanceTimersByTime(BUSY_DELAY_MS);
    expect(seen).toEqual([{ label: "Loading project…" }]);
    vi.advanceTimersByTime(BUSY_MIN_SHOWN_MS + 1000);
    end();
    expect(seen).toEqual([{ label: "Loading project…" }, null]);
  });

  it("keeps a shown indicator for the minimum time so it does not blink", () => {
    const { seen, tracker } = setup();
    const end = tracker.begin("Rescanning…");
    vi.advanceTimersByTime(BUSY_DELAY_MS);
    vi.advanceTimersByTime(50);
    end();
    expect(seen).toEqual([{ label: "Rescanning…" }]);
    vi.advanceTimersByTime(BUSY_MIN_SHOWN_MS - 50 - 1);
    expect(seen).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual([{ label: "Rescanning…" }, null]);
  });

  it("shows the newest label while jobs overlap and goes back to the older one", () => {
    const { seen, tracker } = setup();
    const a = tracker.begin("Loading A…");
    vi.advanceTimersByTime(BUSY_DELAY_MS);
    const b = tracker.begin("Rescanning B…");
    expect(seen[seen.length - 1]).toEqual({ label: "Rescanning B…" });
    b();
    expect(seen[seen.length - 1]).toEqual({ label: "Loading A…" });
    vi.advanceTimersByTime(BUSY_MIN_SHOWN_MS);
    a();
    expect(seen[seen.length - 1]).toBeNull();
  });

  it("ends a job once, however often its end function is called", () => {
    const { seen, tracker } = setup();
    const a = tracker.begin("A");
    const b = tracker.begin("B");
    vi.advanceTimersByTime(BUSY_DELAY_MS + BUSY_MIN_SHOWN_MS);
    a();
    a();
    // B still runs: still busy
    expect(seen[seen.length - 1]).toEqual({ label: "B" });
    b();
    expect(seen[seen.length - 1]).toBeNull();
  });

  it("goes on when new work starts while the last bar waits for its minimum time", () => {
    const { seen, tracker } = setup();
    const a = tracker.begin("A");
    vi.advanceTimersByTime(BUSY_DELAY_MS);
    a();
    const b = tracker.begin("B");
    vi.advanceTimersByTime(BUSY_MIN_SHOWN_MS * 3);
    expect(seen[seen.length - 1]).toEqual({ label: "B" });
    b();
    expect(seen[seen.length - 1]).toBeNull();
  });

  it("starts a new delay after the bar went away", () => {
    const { seen, tracker } = setup();
    const a = tracker.begin("A");
    vi.advanceTimersByTime(BUSY_DELAY_MS + BUSY_MIN_SHOWN_MS);
    a();
    seen.length = 0;
    const b = tracker.begin("B");
    vi.advanceTimersByTime(BUSY_DELAY_MS - 1);
    expect(seen).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual([{ label: "B" }]);
    b();
  });
});
