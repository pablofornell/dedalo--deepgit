/** Spell check of the mock API (browser mode): a few words, so the text menu can be tried. The real one is `src-tauri/src/spell.rs`. */

/** Misspelled word (lower case) and its suggestions. */
const MISTAKES: Record<string, string[]> = {
  recieve: ["receive", "relieve"],
  teh: ["the", "tech", "tea"],
  commt: ["commit", "comet"],
  mesage: ["message", "massage"],
  cancion: ["canción", "cancione"],
  ortografia: ["ortografía"],
};

/** Words the mock knows are right; everything else that is not in `MISTAKES` counts as correct too. */
export function mockSpell(word: string): { correct: boolean; suggestions: string[] } {
  const hit = MISTAKES[word.trim().toLowerCase()];
  return hit ? { correct: false, suggestions: [...hit] } : { correct: true, suggestions: [] };
}
