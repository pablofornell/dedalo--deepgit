/**
 * Browser mock of the git user name and email (`identity_get`, `identity_set`; gitcore `identity.rs`). The global
 * values start filled in. Clear them in Settings, Git, and a commit fails like git does when it does not know who you
 * are (`requireIdentity`), so the "Set name and email" action of the error can be tried.
 */
import { cleanIdentityValue } from "./identityRules";
import type { Identity, IdentityScope, IdentityValues } from "./types";

const empty = (): IdentityValues => ({ name: null, email: null });

let global: IdentityValues = { name: "Alex Rivera", email: "alex.rivera@acme.dev" };
const local = new Map<string, IdentityValues>();

/** The rejection shape of a failed command (same as the Rust `ApiError`). */
const fail = (message: string, detail?: string): never => {
  throw detail ? { message, detail } : { message };
};

/** Like git: the repository value, else the global one, key by key. */
function effective(repoId: string | null): IdentityValues {
  const l = (repoId && local.get(repoId)) || empty();
  return { name: l.name ?? global.name, email: l.email ?? global.email };
}

/** The global, local and effective values; `repoId` null: no repository (local is empty). */
export function identityGet(repoId: string | null): Identity {
  return { global: { ...global }, local: { ...((repoId && local.get(repoId)) || empty()) }, effective: effective(repoId) };
}

/**
 * Sets the fields that are strings (`null` = leave alone; blank = remove the key). Both are checked before anything
 * is written. `log` gets the git command of each change, for the Console tool.
 */
export function identitySet(scope: IdentityScope, repoId: string | null, name: string | null, email: string | null, log: (args: string[]) => void): Identity {
  if (scope === "local" && !repoId) fail("Choose a repository to set its own name and email.");
  const todo: ["name" | "email", string][] = [];
  for (const [field, text] of [["name", name], ["email", email]] as const) {
    if (text === null) continue;
    const r = cleanIdentityValue(field, text);
    if ("error" in r) fail(r.error);
    else todo.push([field, r.value]);
  }
  const values = scope === "global" ? global : (local.get(repoId!) ?? empty());
  for (const [field, value] of todo) {
    values[field] = value || null;
    log(["config", `--${scope}`, ...(value ? [`user.${field}`, value] : ["--unset-all", `user.${field}`])]);
  }
  if (scope === "local") local.set(repoId!, values);
  return identityGet(repoId);
}

/** Fails the way a commit does when git has no name or email for the repository. */
export function requireIdentity(repoId: string): void {
  const e = effective(repoId);
  if (e.name && e.email) return;
  fail(
    "Git does not know your name and email. Set them in Settings, Git, then try again.",
    [
      "Author identity unknown",
      "",
      "*** Please tell me who you are.",
      "",
      "Run",
      "",
      '  git config --global user.email "you@example.com"',
      '  git config --global user.name "Your Name"',
      "",
      "to set your account's default identity.",
      "Omit --global to set the identity only in this repository.",
      "",
      e.email ? `fatal: empty ident name (for <${e.email}>) not allowed` : "fatal: unable to auto-detect email address (got 'user@host.(none)')",
    ].join("\n"),
  );
}

/** Puts the values back to the start (tests). */
export function resetIdentityMock(): void {
  global = { name: "Alex Rivera", email: "alex.rivera@acme.dev" };
  local.clear();
}
