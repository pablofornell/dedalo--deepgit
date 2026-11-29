// @vitest-environment node
import { describe, expect, it } from "vitest";
import { mockInvoke } from "./mock";
import type { OpResult, Workspace, WorkingTree } from "./types";

const call = <T>(cmd: string, args?: Record<string, unknown>) => mockInvoke(cmd, args) as Promise<T>;

async function webCheckout(): Promise<string> {
  const ws = await call<Workspace>("workspace_load");
  const project = ws.projects.find((p) => p.name === "payments-platform");
  const repo = project?.repos.find((r) => r.name === "web-checkout");
  if (!repo) throw new Error("repo missing");
  return repo.id;
}

describe("mock commit_paths (git commit --only)", () => {
  it("commits only the named file and leaves the other staged files staged", async () => {
    const repoId = await webCheckout();
    const before = await call<WorkingTree>("working_tree", { repoId });
    const all = [...before.staged, ...before.unstaged].filter((f) => f.status !== "untracked");
    expect(all.length).toBeGreaterThan(1);
    const [target, ...others] = all;
    await call("stage", { repoId, paths: all.map((f) => f.path) });
    const res = await call<OpResult>("commit_paths", { repoId, message: "Only one file", signOff: false, paths: [target.path] });
    expect(res.ok).toBe(true);
    const after = await call<WorkingTree>("working_tree", { repoId });
    expect(after.staged.some((f) => f.path === target.path)).toBe(false);
    for (const o of others) expect(after.staged.some((f) => f.path === o.path)).toBe(true);
    expect(await call<string>("last_commit_message", { repoId })).toBe("Only one file");
  });

  it("refuses an empty message, no paths and a file with nothing to commit", async () => {
    const repoId = await webCheckout();
    const wt = await call<WorkingTree>("working_tree", { repoId });
    const path = wt.staged[0]?.path ?? "src/none.ts";
    await expect(call("commit_paths", { repoId, message: "  ", signOff: false, paths: [path] })).rejects.toBeTruthy();
    await expect(call("commit_paths", { repoId, message: "m", signOff: false, paths: [] })).rejects.toBeTruthy();
    await expect(call("commit_paths", { repoId, message: "m", signOff: false, paths: ["does/not/exist.txt"] })).rejects.toBeTruthy();
  });
});
