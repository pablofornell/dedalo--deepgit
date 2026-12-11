/**
 * Spelling suggestions for the text menu. The webview underlines misspelled words but cannot say what it would suggest,
 * so the backend checks the word (English and Spanish dictionaries, `src-tauri/src/spell.rs`).
 *
 *   const r = await spellCheck("recieve");   // { correct: false, suggestions: ["receive", ...] }, or null when unknown
 *
 * The menu must open at once: the answer is awaited for a short time only; later answers are still kept for the next click.
 */
import { spellSuggest } from "../api/tauri";
import { settings } from "./settings";

export interface SpellAnswer {
  correct: boolean;
  suggestions: string[];
}

/** How long the menu waits for the backend before it opens without suggestions (ms). */
export const SPELL_WAIT_MS = 150;
const CACHE_LIMIT = 200;
const known = new Map<string, SpellAnswer>();
const pending = new Map<string, Promise<SpellAnswer | null>>();

/** Is the spell check on? Off: fields have no underline and nothing is asked. */
export const spellCheckOn = (): boolean => settings.spellCheck;

function ask(word: string): Promise<SpellAnswer | null> {
  const hit = known.get(word);
  if (hit) return Promise.resolve(hit);
  let p = pending.get(word);
  if (!p) {
    p = spellSuggest(word)
      .then((r): SpellAnswer | null => {
        if (known.size >= CACHE_LIMIT) known.clear();
        known.set(word, r);
        return r;
      })
      .catch(() => null)
      .finally(() => pending.delete(word));
    pending.set(word, p);
  }
  return p;
}

/** The answer for `word`, or null when the backend did not answer in `waitMs` (or failed). A slow answer is kept for the next call. */
export function spellCheck(word: string, waitMs: number = SPELL_WAIT_MS): Promise<SpellAnswer | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), waitMs);
    void ask(word).then((r) => {
      clearTimeout(timer);
      resolve(r);
    });
  });
}
