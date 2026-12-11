//! Spell check for the text menu (`spell_suggest` command). The webview underlines a misspelled word but
//! cannot tell the page its suggestions, so the app checks the word itself.
//!
//! Two Hunspell dictionaries are bundled (English en_US, Spanish es_ES, in `src-tauri/dictionaries/`). They are
//! part of the binary as static text and are only parsed when a right click asks for the first time, so start-up
//! and idle RAM do not change. The parsed dictionaries are dropped again after `IDLE` without a request.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use spellbook::Dictionary;

/// The most suggestions a call returns.
const MAX_SUGGESTIONS: usize = 6;
/// Words longer than this are not checked (they are not words: hashes, paths, base64).
const MAX_WORD_CHARS: usize = 64;
/// The parsed dictionaries are dropped after this time without a request (about 10 MB).
const IDLE: Duration = Duration::from_secs(90);

/// The answer for one word.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SpellResult {
    /// Some bundled language accepts the word (also true for text that is not a word, like "v1.2" or a hash).
    pub correct: bool,
    /// Up to six replacements, English and Spanish mixed (English first). Empty when the word is correct.
    pub suggestions: Vec<String>,
}

/// The bundled languages, in the order their suggestions are listed.
struct Spell {
    dicts: Vec<Dictionary>,
}

impl Spell {
    fn load() -> Self {
        let sources: [(&str, &str); 2] = [
            (
                include_str!("../dictionaries/en_US/index.aff"),
                include_str!("../dictionaries/en_US/index.dic"),
            ),
            (
                include_str!("../dictionaries/es_ES/index.aff"),
                include_str!("../dictionaries/es_ES/index.dic"),
            ),
        ];
        // A dictionary that does not parse is left out: the others still work.
        let dicts = sources
            .iter()
            .filter_map(|(aff, dic)| Dictionary::new(aff, dic).ok())
            .collect();
        Spell { dicts }
    }

    fn lookup(&self, word: &str) -> SpellResult {
        let Some(word) = checkable(word) else {
            return SpellResult {
                correct: true,
                suggestions: Vec::new(),
            };
        };
        if self.dicts.iter().any(|d| d.check(&word)) {
            return SpellResult {
                correct: true,
                suggestions: Vec::new(),
            };
        }
        let lists: Vec<Vec<String>> = self
            .dicts
            .iter()
            .map(|d| {
                let mut out = Vec::new();
                d.suggest(&word, &mut out);
                out
            })
            .collect();
        SpellResult {
            correct: false,
            suggestions: interleave(&lists, MAX_SUGGESTIONS),
        }
    }
}

/// The word as the dictionaries want it (straight apostrophes), or None when it is not worth checking:
/// empty, too long, with digits or without letters.
fn checkable(word: &str) -> Option<String> {
    let word = word.trim();
    let len = word.chars().count();
    if len == 0 || len > MAX_WORD_CHARS {
        return None;
    }
    if !word.chars().any(char::is_alphabetic) || word.chars().any(|c| c.is_numeric()) {
        return None;
    }
    Some(word.replace(['\u{2019}', '\u{2018}'], "'"))
}

/// Takes one from each list in turn (the first list first) until `max` are taken, without duplicates.
fn interleave(lists: &[Vec<String>], max: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let longest = lists.iter().map(Vec::len).max().unwrap_or(0);
    'rows: for i in 0..longest {
        for list in lists {
            let Some(s) = list.get(i) else { continue };
            if !out.contains(s) {
                out.push(s.clone());
                if out.len() == max {
                    break 'rows;
                }
            }
        }
    }
    out
}

/// The parsed dictionaries and when they were last used.
struct Cache {
    spell: Option<Arc<Spell>>,
    last_used: Option<Instant>,
    /// A task that will drop the dictionaries is waiting.
    reaper: bool,
}

static CACHE: Mutex<Cache> = Mutex::new(Cache {
    spell: None,
    last_used: None,
    reaper: false,
});

fn cache() -> std::sync::MutexGuard<'static, Cache> {
    CACHE.lock().unwrap_or_else(|e| e.into_inner())
}

/// The dictionaries (parsed now when they are not in memory), and a note that they were just used.
fn acquire() -> Arc<Spell> {
    let mut c = cache();
    c.last_used = Some(Instant::now());
    let spell = c
        .spell
        .get_or_insert_with(|| Arc::new(Spell::load()))
        .clone();
    if !c.reaper {
        c.reaper = true;
        tauri::async_runtime::spawn(reap());
    }
    spell
}

/// Waits until `IDLE` has passed since the last request, then drops the dictionaries and gives the heap back.
async fn reap() {
    let mut wait = IDLE;
    loop {
        tokio::time::sleep(wait).await;
        let mut c = cache();
        let idle = c.last_used.map_or(IDLE, |t| t.elapsed());
        if idle >= IDLE {
            c.spell = None;
            c.reaper = false;
            drop(c);
            crate::memory::release_free_heap();
            return;
        }
        wait = IDLE - idle;
    }
}

/// Checks one word and, when it is misspelled in every bundled language, suggests replacements.
pub fn check(word: &str) -> SpellResult {
    if checkable(word).is_none() {
        return SpellResult {
            correct: true,
            suggestions: Vec::new(),
        };
    }
    acquire().lookup(word)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spell() -> Spell {
        Spell::load()
    }

    #[test]
    fn both_languages_are_loaded() {
        assert_eq!(spell().dicts.len(), 2);
    }

    #[test]
    fn accepts_english_and_spanish_words() {
        let s = spell();
        for w in [
            "commit",
            "Branch",
            "don't",
            "don\u{2019}t",
            "canci\u{f3}n",
            "gracias",
            "HELLO",
        ] {
            assert!(s.lookup(w).correct, "{w} should be correct");
        }
    }

    #[test]
    fn suggests_for_a_misspelled_word() {
        let r = spell().lookup("recieve");
        assert!(!r.correct);
        assert!(
            r.suggestions.contains(&"receive".to_string()),
            "{:?}",
            r.suggestions
        );
        assert!(r.suggestions.len() <= MAX_SUGGESTIONS);
        let r = spell().lookup("cancion");
        assert!(!r.correct);
        assert!(
            r.suggestions.iter().any(|s| s == "canci\u{f3}n"),
            "{:?}",
            r.suggestions
        );
    }

    #[test]
    fn text_that_is_not_a_word_is_left_alone() {
        let s = spell();
        for w in ["", "   ", "v1.2", "a1b2c3", "1234", "----", &"x".repeat(80)] {
            assert_eq!(
                s.lookup(w),
                SpellResult {
                    correct: true,
                    suggestions: vec![]
                },
                "{w:?}"
            );
        }
    }

    #[test]
    fn suggestions_alternate_between_languages_without_duplicates() {
        let lists = vec![
            vec!["a".to_string(), "b".to_string(), "c".to_string()],
            vec!["x".to_string(), "a".to_string(), "y".to_string()],
        ];
        assert_eq!(interleave(&lists, 6), ["a", "x", "b", "c", "y"]);
        assert_eq!(interleave(&lists, 3), ["a", "x", "b"]);
        assert!(interleave(&[], 6).is_empty());
    }
}
