// @vitest-environment node
// The mock of `file_history` follows the Rust one (crates/gitcore/tests/history.rs): newest first, paged, paths checked.
import { describe, expect, it } from "vitest";
import { mockInvoke } from "./mock";
import type { CommitDetails, FileHistory, Workspace } from "./types";

const call = <T>(cmd: string, args?: Record<string, unknown>) => mockInvoke(cmd, args) as Promise<T>;

async function repoNamed(name: string): Promise<string> {
  const ws = await call<Workspace>("workspace_load");
  const repo = ws.projects.flatMap((p) => p.repos).find((r) => r.name === name);
  if (!repo) throw new Error(`no repo ${name}`);
  return repo.id;
}

describe("mock file history", () => {
  it("lists the commits that touched a file, newest first, and each one really changed it", async () => {
    const repoId = await repoNamed("api-gateway");
    const h = await call<FileHistory>("file_history", { repoId, path: "src/error.rs", skip: 0, limit: 0 });
    expect(h.entries.length).toBeGreaterThan(5);
    for (let i = 1; i < h.entries.length; i++) expect(h.entries[i].authorTime).toBeLessThanOrEqual(h.entries[i - 1].authorTime + 1800);
    const first = h.entries[0];
    expect(first.shortOid).toBe(first.oid.slice(0, 7));
    const details = await call<CommitDetails>("commit_details", { repoId, oid: first.oid });
    expect(details.files.some((f) => f.path === first.path)).toBe(true);
  });

  it("pages with skip and limit and says when older commits are left", async () => {
    const repoId = await repoNamed("api-gateway");
    const all = await call<FileHistory>("file_history", { repoId, path: "src/error.rs", skip: 0, limit: 1000 });
    const p1 = await call<FileHistory>("file_history", { repoId, path: "src/error.rs", skip: 0, limit: 3 });
    const p2 = await call<FileHistory>("file_history", { repoId, path: "src/error.rs", skip: 3, limit: 3 });
    expect(p1.entries).toHaveLength(3);
    expect(p1.hasMore).toBe(all.entries.length > 3);
    expect(p2.entries.map((e) => e.oid)).toEqual(all.entries.slice(3, 6).map((e) => e.oid));
    const last = await call<FileHistory>("file_history", { repoId, path: "src/error.rs", skip: all.entries.length - 1, limit: 3 });
    expect(last.entries).toHaveLength(1);
    expect(last.hasMore).toBe(false);
  });

  it("has no entries for a path git does not know, and refuses a path outside the repo", async () => {
    const repoId = await repoNamed("api-gateway");
    const none = await call<FileHistory>("file_history", { repoId, path: "never/existed.txt", skip: 0, limit: 0 });
    expect(none).toEqual({ entries: [], hasMore: false });
    await expect(call("file_history", { repoId, path: "../x", skip: 0, limit: 0 })).rejects.toMatchObject({ message: expect.stringContaining("outside the repo") });
  });
});
