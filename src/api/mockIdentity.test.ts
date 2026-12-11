// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { mockInvoke } from "./mock";
import { resetIdentityMock } from "./mockIdentity";
import { isMissingIdentityError } from "./identityRules";
import type { Identity, Workspace, WorkingTree } from "./types";

const call = <T>(cmd: string, args?: Record<string, unknown>) => mockInvoke(cmd, args) as Promise<T>;

async function webCheckout(): Promise<string> {
  const ws = await call<Workspace>("workspace_load");
  const repo = ws.projects.find((p) => p.name === "payments-platform")?.repos.find((r) => r.name === "web-checkout");
  if (!repo) throw new Error("repo missing");
  return repo.id;
}

beforeEach(() => resetIdentityMock());

describe("mock identity_get and identity_set", () => {
  it("reads the global values, and nothing local without a repository", async () => {
    const id = await call<Identity>("identity_get", { repoId: null });
    expect(id.global.name).toBeTruthy();
    expect(id.local).toEqual({ name: null, email: null });
    expect(id.effective).toEqual(id.global);
  });

  it("writes global values trimmed, leaves a null field alone and removes a blank one", async () => {
    let id = await call<Identity>("identity_set", { scope: "global", repoId: null, name: "  Ada Lovelace ", email: null });
    expect(id.global.name).toBe("Ada Lovelace");
    expect(id.global.email).toBe("alex.rivera@acme.dev");
    id = await call<Identity>("identity_set", { scope: "global", repoId: null, name: null, email: "" });
    expect(id.global.email).toBeNull();
    expect(id.global.name).toBe("Ada Lovelace");
  });

  it("the repository value wins, and removing it goes back to the global one", async () => {
    const repoId = await webCheckout();
    let id = await call<Identity>("identity_set", { scope: "local", repoId, name: null, email: "me@work.example" });
    expect(id.local.email).toBe("me@work.example");
    expect(id.effective.email).toBe("me@work.example");
    expect(id.effective.name).toBe(id.global.name);
    expect((await call<Identity>("identity_get", { repoId: null })).effective.email).toBe(id.global.email);
    id = await call<Identity>("identity_set", { scope: "local", repoId, name: null, email: "" });
    expect(id.local.email).toBeNull();
    expect(id.effective.email).toBe(id.global.email);
  });

  it("refuses a local write without a repository and a value with a line break, writing nothing", async () => {
    await expect(call("identity_set", { scope: "local", repoId: null, name: "Ada", email: null })).rejects.toMatchObject({ message: expect.stringContaining("Choose a repository") });
    await expect(call("identity_set", { scope: "global", repoId: null, name: "Ada", email: "a\nb" })).rejects.toBeTruthy();
    expect((await call<Identity>("identity_get", { repoId: null })).global.name).toBe("Alex Rivera");
  });

  it("a commit fails like git when the identity is missing, and works again once it is set", async () => {
    const repoId = await webCheckout();
    await call("identity_set", { scope: "global", repoId: null, name: "", email: "" });
    const wt = await call<WorkingTree>("working_tree", { repoId });
    await call("stage", { repoId, paths: [...wt.staged, ...wt.unstaged].filter((f) => f.status !== "untracked").map((f) => f.path) });
    const err = await call("commit", { repoId, message: "x", amend: false, signOff: false }).catch((e: unknown) => e as { message: string; detail?: string });
    expect(isMissingIdentityError(err as { message: string; detail?: string })).toBe(true);
    // a repository value is enough for git
    await call("identity_set", { scope: "local", repoId, name: "Ada", email: "ada@example.com" });
    await expect(call("commit", { repoId, message: "x", amend: false, signOff: false })).resolves.toMatchObject({ ok: true });
  });
});
