// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const spellSuggest = vi.fn();
vi.mock("../api/tauri", () => ({ spellSuggest: (w: string) => spellSuggest(w) }));
vi.mock("./settings", () => ({ settings: { spellCheck: true } }));

const load = async () => (await import("./spell")).spellCheck;

describe("spellCheck", () => {
  beforeEach(() => {
    vi.resetModules();
    spellSuggest.mockReset();
  });

  it("returns the backend answer", async () => {
    spellSuggest.mockResolvedValue({ correct: false, suggestions: ["receive"] });
    expect(await (await load())("recieve")).toEqual({ correct: false, suggestions: ["receive"] });
  });

  it("gives null when the backend is too slow, and keeps the late answer for the next click", async () => {
    let answer!: (v: unknown) => void;
    spellSuggest.mockReturnValue(new Promise((r) => (answer = r)));
    const spellCheck = await load();
    expect(await spellCheck("recieve", 10)).toBeNull();
    answer({ correct: false, suggestions: ["receive"] });
    await Promise.resolve();
    expect(await spellCheck("recieve", 10)).toEqual({ correct: false, suggestions: ["receive"] });
    expect(spellSuggest).toHaveBeenCalledTimes(1);
  });

  it("gives null when the backend fails", async () => {
    spellSuggest.mockRejectedValue(new Error("boom"));
    expect(await (await load())("recieve")).toBeNull();
  });
});
