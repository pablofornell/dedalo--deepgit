// @vitest-environment node
import { describe, expect, it } from "vitest";
import { cleanIdentityValue, identityWarning, isMissingIdentityError } from "./identityRules";

describe("cleanIdentityValue", () => {
  it("trims, and an empty result means remove", () => {
    expect(cleanIdentityValue("name", "  Ada Lovelace ")).toEqual({ value: "Ada Lovelace" });
    expect(cleanIdentityValue("email", "   ")).toEqual({ value: "" });
  });
  it("refuses line breaks and control characters", () => {
    expect(cleanIdentityValue("name", "Ada\nLovelace")).toEqual({ error: "The name cannot contain a line break or a control character." });
    expect(cleanIdentityValue("email", "a@b\u0000c")).toEqual({ error: "The email cannot contain a line break or a control character." });
  });
  it("keeps unusual but valid text", () => {
    expect(cleanIdentityValue("name", "Åsa Müller-Ñ 山田")).toEqual({ value: "Åsa Müller-Ñ 山田" });
    expect(cleanIdentityValue("name", "-x")).toEqual({ value: "-x" });
  });
});

describe("identityWarning", () => {
  it("says nothing about an empty value", () => {
    expect(identityWarning("email", "")).toBeNull();
    expect(identityWarning("name", "  ")).toBeNull();
  });
  it("accepts an email with an @ and no spaces", () => {
    expect(identityWarning("email", "ada@example.com")).toBeNull();
    expect(identityWarning("email", "ada+git@localhost")).toBeNull();
    expect(identityWarning("email", " ada@example.com ")).toBeNull();
  });
  it("warns about an email without @ or with spaces", () => {
    expect(identityWarning("email", "ada")).toMatch(/name@host/);
    expect(identityWarning("email", "ada @example.com")).toMatch(/name@host/);
    expect(identityWarning("email", "@example.com")).toMatch(/name@host/);
    expect(identityWarning("email", "ada@")).toMatch(/name@host/);
    expect(identityWarning("email", "a@b@c")).toMatch(/name@host/);
  });
  it("warns about angle brackets in a name, nothing else", () => {
    expect(identityWarning("name", "Ada <ada@example.com>")).toMatch(/removes < and >/);
    expect(identityWarning("name", "Ada Lovelace")).toBeNull();
    expect(identityWarning("name", "x")).toBeNull();
  });
});

describe("isMissingIdentityError", () => {
  it("knows the message of the backend and the text of git", () => {
    expect(isMissingIdentityError({ message: "Git does not know your name and email. Set them in Settings, Git, then try again." })).toBe(true);
    expect(isMissingIdentityError({ message: "x", detail: "Author identity unknown\n\n*** Please tell me who you are." })).toBe(true);
    expect(isMissingIdentityError({ message: "fatal: unable to auto-detect email address (got 'me@host.(none)')" })).toBe(true);
    expect(isMissingIdentityError({ message: "fatal: empty ident name (for <>) not allowed" })).toBe(true);
    expect(isMissingIdentityError({ message: "Committer identity unknown" })).toBe(true);
  });
  it("is false for other errors", () => {
    expect(isMissingIdentityError({ message: "Nothing to commit. Stage changes first." })).toBe(false);
    expect(isMissingIdentityError({ message: "Push rejected", detail: "[rejected] main -> main" })).toBe(false);
    expect(isMissingIdentityError({})).toBe(false);
  });
});
