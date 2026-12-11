/**
 * Rules for the git user name and email of the Settings page (`features/settings/sections/Git.tsx`), shared with the
 * browser mock. Pure functions, no state.
 */

export type IdentityField = "name" | "email";

const FIELD_LABEL: Record<IdentityField, string> = { name: "name", email: "email" };

/**
 * The text to save for a field: trimmed. An empty result means "remove the key". A line break or another control
 * character is refused (the backend refuses it too: a config value is one line).
 */
export function cleanIdentityValue(field: IdentityField, text: string): { value: string } | { error: string } {
  const value = text.trim();
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(value)) return { error: `The ${FIELD_LABEL[field]} cannot contain a line break or a control character.` };
  return { value };
}

/**
 * A hint about a value that git accepts but that is probably a mistake, or null. It never blocks a save:
 * git decides what it takes. An empty value has no hint (it removes the setting).
 */
export function identityWarning(field: IdentityField, text: string): string | null {
  const value = text.trim();
  if (!value) return null;
  if (field === "email") {
    return /^[^\s@]+@[^\s@]+$/.test(value) ? null : "Should look like name@host, with no spaces.";
  }
  return /[<>]/.test(value) ? "Git removes < and > from a name." : null;
}

/**
 * True when a failed git command failed because git does not know who the user is (no `user.name` or `user.email`).
 * Looks at the message (the backend words it) and at git's own text in `detail`.
 */
export function isMissingIdentityError(e: { message?: string; detail?: string }): boolean {
  const text = `${e.message ?? ""}\n${e.detail ?? ""}`;
  return /does not know your name and email|please tell me who you are|(author|committer) identity unknown|unable to auto-detect email address|empty ident name/i.test(text);
}
