// @vitest-environment node
import { describe, expect, it } from "vitest";
import { isSpellable, spellTarget, wordAt, wordAtChar } from "./spellWord";

describe("wordAt", () => {
  const text = "Fix the recieve bug";

  it("finds the word around a caret in the middle, at the start and at the end", () => {
    expect(wordAt(text, 11)).toEqual({ start: 8, end: 15, word: "recieve" });
    expect(wordAt(text, 8)).toEqual({ start: 8, end: 15, word: "recieve" });
    expect(wordAt(text, 15)).toEqual({ start: 8, end: 15, word: "recieve" });
  });

  it("finds nothing between spaces, in an empty text or out of range", () => {
    expect(wordAt("a  b", 2)).toBeNull();
    expect(wordAt("", 0)).toBeNull();
    expect(wordAt("word", 9)).toBeNull();
    expect(wordAt("word", -1)).toBeNull();
  });

  it("stops at punctuation", () => {
    expect(wordAt("(teh), next", 2)).toEqual({ start: 1, end: 4, word: "teh" });
    expect(wordAt("one-two", 5)).toEqual({ start: 4, end: 7, word: "two" });
    expect(wordAt("end.", 3)).toEqual({ start: 0, end: 3, word: "end" });
  });

  it("keeps an apostrophe inside a word and drops one at the edge", () => {
    expect(wordAt("it doesn't work", 6)?.word).toBe("doesn't");
    expect(wordAt("l’été", 2)?.word).toBe("l’été");
    expect(wordAt("'quoted' text", 3)).toEqual({ start: 1, end: 7, word: "quoted" });
    expect(wordAt("'quoted' text", 0)).toBeNull();
  });

  it("reads accented and non-Latin letters as letters", () => {
    expect(wordAt("la canción es", 7)).toEqual({ start: 3, end: 10, word: "canción" });
    expect(wordAt("привет mir", 2)?.word).toBe("привет");
  });

  it("does not offer words with digits or underscores", () => {
    expect(wordAt("v1.2", 1)).toBeNull();
    expect(wordAt("abc123 def", 3)).toBeNull();
    expect(wordAt("snake_case", 2)).toBeNull();
    expect(wordAt("fix 1234", 6)).toBeNull();
  });

  it("counts a surrogate pair as one character", () => {
    expect(wordAt("𝐀bc d", 2)?.word).toBe("𝐀bc");
  });
});

describe("wordAtChar", () => {
  const text = "one wrold, two";
  it("gives the word when the pointer is on one of its characters", () => {
    expect(wordAtChar(text, 4)).toEqual({ start: 4, end: 9, word: "wrold" });
    expect(wordAtChar(text, 8)).toEqual({ start: 4, end: 9, word: "wrold" });
  });
  it("gives nothing on the space or the punctuation next to a word", () => {
    expect(wordAtChar(text, 3)).toBeNull();
    expect(wordAtChar(text, 9)).toBeNull();
    expect(wordAtChar(text, 10)).toBeNull();
    expect(wordAtChar(text, 99)).toBeNull();
  });
});

describe("spellTarget", () => {
  it("uses the caret when nothing is selected", () => {
    expect(spellTarget("hello wrold", 9, 9)).toEqual({ start: 6, end: 11, word: "wrold" });
  });

  it("uses a selection that is exactly one word, ignoring spaces around it", () => {
    expect(spellTarget("hello wrold", 6, 11)).toEqual({ start: 6, end: 11, word: "wrold" });
    expect(spellTarget("hello wrold", 5, 11)).toEqual({ start: 6, end: 11, word: "wrold" });
    expect(spellTarget("hello wrold ", 11, 5)).toEqual({ start: 6, end: 11, word: "wrold" });
  });

  it("gives nothing for a selection of several words, of part of a word with punctuation or of blanks", () => {
    expect(spellTarget("hello wrold", 0, 11)).toBeNull();
    expect(spellTarget("a wrold.", 2, 8)).toBeNull();
    expect(spellTarget("a   b", 1, 4)).toBeNull();
  });

  it("allows a selection of part of a word", () => {
    expect(spellTarget("wrold", 1, 3)).toEqual({ start: 1, end: 3, word: "ro" });
  });
});

describe("isSpellable", () => {
  it("accepts plain words and refuses the rest", () => {
    expect(isSpellable("don't")).toBe(true);
    expect(isSpellable("")).toBe(false);
    expect(isSpellable("a1")).toBe(false);
    expect(isSpellable("'a")).toBe(false);
    expect(isSpellable("two words")).toBe(false);
  });
});
