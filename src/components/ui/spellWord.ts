/**
 * Finds the word a right click is on, for the spelling suggestions of the text menu (`contextGuard.ts`). Pure, so it is
 * tested. Offsets are UTF-16 indices into the text of the field, the same ones `selectionStart` uses.
 *
 * A word is letters (and combining marks) with single apostrophes inside ("don't", "l’été"). Digits and `_` are read as
 * part of the token but make it "not a word" (hashes, `snake_case`, versions): those are never offered a correction.
 */

/** One word of the text. `start` and `end` are the range to replace. */
export interface WordRange {
  start: number;
  end: number;
  word: string;
}

const LETTER = /^[\p{L}\p{M}]$/u;
/** Characters that join a token without being letters: digits and `_`. */
const GLUE = /^[\p{N}_]$/u;
const APOSTROPHE = /^['’]$/;
/** A whole selected word: letters with single apostrophes between them. */
const PLAIN_WORD = /^[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*$/u;

/** The code point that ends at `i` (a surrogate pair counts as one character). */
function before(text: string, i: number): string {
  if (i <= 0) return "";
  const lo = text.charCodeAt(i - 1);
  if (lo >= 0xdc00 && lo <= 0xdfff && i >= 2) {
    const hi = text.charCodeAt(i - 2);
    if (hi >= 0xd800 && hi <= 0xdbff) return text.slice(i - 2, i);
  }
  return text[i - 1];
}

/** The code point that starts at `i`. */
function after(text: string, i: number): string {
  const cp = text.codePointAt(i);
  return cp === undefined ? "" : String.fromCodePoint(cp);
}

const isTokenChar = (ch: string): boolean => ch !== "" && (LETTER.test(ch) || GLUE.test(ch));

/** The token (letters, digits, `_`, inner apostrophes) that touches the gap at `offset`, or null on spaces and punctuation. */
function tokenAt(text: string, offset: number): WordRange | null {
  if (offset < 0 || offset > text.length) return null;
  let start = offset;
  for (;;) {
    const ch = before(text, start);
    if (isTokenChar(ch)) start -= ch.length;
    else if (APOSTROPHE.test(ch) && isTokenChar(before(text, start - 1))) start -= 1;
    else break;
  }
  let end = offset;
  for (;;) {
    const ch = after(text, end);
    if (isTokenChar(ch)) end += ch.length;
    else if (APOSTROPHE.test(ch) && isTokenChar(after(text, end + 1))) end += 1;
    else break;
  }
  // an apostrophe at the edge of the click ("'word" with the caret before it) is not part of the word
  return end > start ? { start, end, word: text.slice(start, end) } : null;
}

/** True when the token is a plain word that a dictionary can judge (no digits, no `_`, at least one letter). */
export function isSpellable(word: string): boolean {
  return PLAIN_WORD.test(word);
}

/** The word that touches `offset` (the caret, or the point of the click), or null when there is none or it is not a plain word. */
export function wordAt(text: string, offset: number): WordRange | null {
  const t = tokenAt(text, offset);
  return t && isSpellable(t.word) ? t : null;
}

/** The word whose characters include the one at `index` (the character under the pointer), or null on spaces, punctuation and non-words. */
export function wordAtChar(text: string, index: number): WordRange | null {
  const w = wordAt(text, index);
  return w && w.start <= index && index < w.end ? w : null;
}

/**
 * The word to check for a field with the selection `start..end`: the word at the caret when nothing is selected; the
 * selection itself when it is exactly one word (spaces around it are ignored); otherwise null.
 */
export function spellTarget(text: string, start: number, end: number): WordRange | null {
  if (start === end) return wordAt(text, start);
  const lo = Math.max(0, Math.min(start, end));
  const hi = Math.min(text.length, Math.max(start, end));
  const picked = text.slice(lo, hi);
  const lead = picked.length - picked.trimStart().length;
  const word = picked.trim();
  return isSpellable(word) ? { start: lo + lead, end: lo + lead + word.length, word } : null;
}
