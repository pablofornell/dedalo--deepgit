//! The files of one revision, as a clean clone would have them (`git ls-tree -r`), compared with
//! the worktree. Used by "Remote files": the tree of `origin/main` without the untracked and
//! ignored files of the disk, with a mark on each file that is not the same on the disk.

use std::collections::{HashMap, VecDeque};
use std::path::Path;
use std::time::Duration;

use crate::error::{check_name, GitError};
use crate::files::{IgnoredEntries, MAX_LISTED_FILES};
use crate::model::{
    GrepFile, GrepLine, GrepQuery, GrepResult, LocalOnlyFile, LocalOnlyKind, RevTree, RevTreeFile,
    TreeEntryKind, TreeLocalState,
};
use crate::runner::{Git, RecordsOpts};
use crate::RepoInfo;

/// The commit that `rev` (a branch, a remote branch, a tag or a commit) names.
fn resolve_rev(git: &Git, repo: &RepoInfo, rev: &str) -> Result<String, GitError> {
    check_name("revision", rev)?;
    let rev = rev.trim();
    if rev.is_empty() {
        return Err(GitError::Invalid("no revision given".into()));
    }
    let spec = format!("{rev}^{{commit}}");
    let resolved = git.run_unchecked(
        Path::new(&repo.path),
        Some(repo.id.as_str()),
        &["rev-parse", "-q", "--verify", &spec],
        false,
        None,
    )?;
    if resolved.code != 0 {
        let message = if rev == "HEAD" {
            "This repository has no commit yet.".to_string()
        } else {
            format!("{rev} does not exist in this repository. Fetch, or choose another branch.")
        };
        return Err(GitError::Invalid(message));
    }
    Ok(resolved.stdout.trim().to_string())
}

/// The files of `rev` (a branch, a remote branch, a tag or a commit) and how the worktree differs.
///
/// - `files`: every blob, symlink and submodule of the revision, sorted by path, with its size and
///   `local`: `same`, `modified` (the disk or the index has other content or another mode) or
///   `missing` (not on the disk).
/// - `local_only`: what the disk has and the revision has not: files that are tracked here but not
///   there (`added`), untracked files, and ignored entries (an ignored folder is one entry that ends
///   with "/").
///
/// Both lists stop at `MAX_LISTED_FILES`; `truncated` says so.
pub fn rev_tree(git: &Git, repo: &RepoInfo, rev: &str) -> Result<RevTree, GitError> {
    let oid = resolve_rev(git, repo, rev)?;
    let root = Path::new(&repo.path);
    let id = Some(repo.id.as_str());

    // The tree of the revision.
    let out = git.run(
        root,
        id,
        &["ls-tree", "-r", "-z", "--long", "--full-tree", &oid],
        false,
    )?;
    let mut files = parse_ls_tree(&out.stdout)?;
    files.sort_by(|a, b| a.path.as_bytes().cmp(b.path.as_bytes()));
    let mut truncated = files.len() > MAX_LISTED_FILES;
    files.truncate(MAX_LISTED_FILES);

    // The revision against the worktree (the index included), tracked files only.
    let out = git.run(
        root,
        id,
        &[
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--no-renames",
            "--ignore-submodules=dirty",
            "--name-status",
            "-z",
            &oid,
            "--",
        ],
        false,
    )?;
    let changes = parse_name_status(&out.stdout)?;

    let mut local_only: Vec<LocalOnlyFile> = Vec::new();
    let mut by_path: HashMap<&str, usize> = HashMap::with_capacity(files.len());
    for (i, f) in files.iter().enumerate() {
        by_path.insert(f.path.as_str(), i);
    }
    let mut states: Vec<(usize, TreeLocalState)> = Vec::new();
    for (code, path) in changes {
        match code {
            'A' => local_only.push(LocalOnlyFile {
                path,
                kind: LocalOnlyKind::Added,
            }),
            'D' => {
                if let Some(&i) = by_path.get(path.as_str()) {
                    states.push((i, TreeLocalState::Missing));
                }
            }
            _ => {
                if let Some(&i) = by_path.get(path.as_str()) {
                    states.push((i, TreeLocalState::Modified));
                }
            }
        }
    }
    drop(by_path);
    for (i, s) in states {
        files[i].local = s;
    }

    // Untracked files that are not ignored.
    let mut untracked_full = false;
    git.run_records(
        root,
        id,
        &["ls-files", "-z", "--others", "--exclude-standard"],
        |p| {
            if local_only.len() >= MAX_LISTED_FILES {
                untracked_full = true;
                return false;
            }
            local_only.push(LocalOnlyFile {
                path: p.to_string(),
                kind: LocalOnlyKind::Untracked,
            });
            true
        },
    )?;

    // Ignored entries: an ignored folder is one entry.
    let mut ignored = IgnoredEntries::new(MAX_LISTED_FILES);
    git.run_records(
        root,
        id,
        &[
            "ls-files",
            "-z",
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
        ],
        |p| ignored.push(p),
    )?;
    let (ignored, ignored_full) = ignored.finish();
    local_only.extend(ignored.into_iter().map(|path| LocalOnlyFile {
        path,
        kind: LocalOnlyKind::Ignored,
    }));

    local_only.sort_by(|a, b| a.path.as_bytes().cmp(b.path.as_bytes()));
    local_only.dedup_by(|a, b| a.path == b.path);
    truncated |= untracked_full || ignored_full || local_only.len() > MAX_LISTED_FILES;
    local_only.truncate(MAX_LISTED_FILES);

    Ok(RevTree {
        oid,
        files,
        local_only,
        truncated,
    })
}

/// Most matching lines `rev_grep` returns.
pub const MAX_GREP_LINES: usize = 5000;
/// How long a search may run. A search that goes past it stops with what it found and
/// `truncated = true`.
pub const GREP_TIMEOUT: Duration = Duration::from_secs(20);
/// Characters kept of a matching line.
const MAX_GREP_LINE_CHARS: usize = 1000;
/// Most alternatives one glob may expand to (`{a,b}{c,d}...` grows fast).
const MAX_BRACE_EXPANSIONS: usize = 256;
/// The locale of `git grep`: case folding and `.` follow it, so "ñ" and "Ñ" are one letter. Not on
/// Windows: git for Windows reads UTF-8 on its own and has no such locale.
const GREP_LOCALE: Option<&str> = if cfg!(unix) { Some("C.UTF-8") } else { None };

/// Searches the files of `rev` (the commit, not the disk), like "Search in files" of an editor.
///
/// Runs `git grep` on the commit: binary files are skipped, an empty pattern gives an empty result,
/// a regular expression that git rejects gives `GitError::Invalid`. A regex uses PCRE (`-P`), or
/// POSIX extended (`-E`) when this git was built without PCRE. `include` / `exclude` are globs like
/// those of VS Code: a pattern without "/" matches in any folder (`*.ts`), a folder matches what is
/// inside it (`src`, `src/**`). Files come sorted by path; it stops at `MAX_GREP_LINES` lines or
/// after `GREP_TIMEOUT`, and `truncated` says so.
pub fn rev_grep(
    git: &Git,
    repo: &RepoInfo,
    rev: &str,
    query: &GrepQuery,
) -> Result<GrepResult, GitError> {
    rev_grep_with_limits(git, repo, rev, query, MAX_GREP_LINES, GREP_TIMEOUT)
}

/// `rev_grep` with another line limit (the tests use a small one).
pub fn rev_grep_with_limit(
    git: &Git,
    repo: &RepoInfo,
    rev: &str,
    query: &GrepQuery,
    limit: usize,
) -> Result<GrepResult, GitError> {
    rev_grep_with_limits(git, repo, rev, query, limit, GREP_TIMEOUT)
}

/// `rev_grep` with another line limit and time limit.
pub fn rev_grep_with_limits(
    git: &Git,
    repo: &RepoInfo,
    rev: &str,
    query: &GrepQuery,
    limit: usize,
    timeout: Duration,
) -> Result<GrepResult, GitError> {
    let oid = resolve_rev(git, repo, rev)?;
    if query.pattern.is_empty() {
        return Ok(GrepResult {
            files: Vec::new(),
            truncated: false,
        });
    }
    if query.pattern.contains(['\n', '\r', '\0']) {
        return Err(GitError::Invalid(
            "The search text cannot contain a line break.".into(),
        ));
    }
    let mut specs: Vec<String> = Vec::new();
    for g in &query.include {
        specs.extend(pathspecs(g, false)?);
    }
    for g in &query.exclude {
        specs.extend(pathspecs(g, true)?);
    }

    let run = |pcre: bool| grep_run(git, repo, &oid, query, &specs, limit, timeout, pcre);
    let mut result = run(query.regex);
    // A git built without PCRE refuses `-P`: read the regex as POSIX extended instead.
    if query.regex && result.as_ref().is_err_and(pcre_missing) {
        result = run(false);
    }
    result.map_err(|e| match e {
        GitError::Command {
            code: 128, stderr, ..
        } => {
            let msg = stderr
                .trim()
                .strip_prefix("fatal: ")
                .unwrap_or(stderr.trim());
            if query.regex {
                GitError::Invalid(format!("Invalid regular expression: {msg}"))
            } else {
                GitError::Invalid(msg.to_string())
            }
        }
        other => other,
    })
}

/// git was built without PCRE (`-P` is refused with "cannot use Perl-compatible regexes when not
/// compiled with USE_LIBPCRE").
fn pcre_missing(e: &GitError) -> bool {
    matches!(e, GitError::Command { stderr, .. }
        if stderr.contains("Perl-compatible") && stderr.contains("not compiled"))
}

/// One `git grep`. `pcre`: a regex is read as PCRE, else as POSIX extended. The errors are git's.
#[allow(clippy::too_many_arguments)]
fn grep_run(
    git: &Git,
    repo: &RepoInfo,
    oid: &str,
    query: &GrepQuery,
    specs: &[String],
    limit: usize,
    timeout: Duration,
    pcre: bool,
) -> Result<GrepResult, GitError> {
    let mut args: Vec<&str> = vec!["grep", "-n", "-I", "--null", "--no-color"];
    if !query.case_sensitive {
        args.push("-i");
    }
    if query.whole_word {
        args.push("-w");
    }
    args.push(match (query.regex, pcre) {
        (false, _) => "-F",
        (true, true) => "-P",
        (true, false) => "-E",
    });
    args.extend(["-e", query.pattern.as_str(), oid, "--"]);
    args.extend(specs.iter().map(String::as_str));

    // The output is `<oid>:<path> NUL <line> NUL <text> LF`, so the NUL-split records go
    // path, line, "<text> LF <next path>", line, ... A text that has a NUL itself (a file that
    // `-I` took for text, its first NUL is past the first 8000 bytes) comes in several records: the
    // text goes on until a record has the LF, and each NUL is shown as U+FFFD.
    enum Next {
        Path,
        Line,
        Text,
    }
    let prefix = oid.len() + 1;
    let mut next = Next::Path;
    let mut path = String::new();
    let mut line = 0u32;
    let mut text = String::new();
    let mut count = 0usize;
    let mut truncated = false;
    let mut files: Vec<GrepFile> = Vec::new();
    let opts = RecordsOpts {
        ok_codes: &[0, 1],
        locale: GREP_LOCALE,
        timeout: Some(timeout),
    };
    let timed_out = git.run_records_with(
        Path::new(&repo.path),
        Some(repo.id.as_str()),
        &args,
        &opts,
        |rec| {
            match next {
                Next::Path => {
                    path = rec.get(prefix..).unwrap_or(rec).to_string();
                    next = Next::Line;
                    return true;
                }
                Next::Line => {
                    if let Ok(n) = rec.parse::<u32>() {
                        line = n;
                        text.clear();
                        next = Next::Text;
                        return true;
                    }
                    // Not a line number: not what git writes. Read it as text.
                    next = Next::Text;
                }
                Next::Text => {}
            }
            let Some((last, rest)) = rec.split_once('\n') else {
                // The line goes on after a NUL.
                push_text(&mut text, rec);
                text.push('\u{FFFD}');
                return true;
            };
            push_text(&mut text, last);
            if count >= limit {
                truncated = true;
                return false;
            }
            count += 1;
            let shown = text.strip_suffix('\r').unwrap_or(&text);
            let entry = GrepLine {
                line,
                text: shown.chars().take(MAX_GREP_LINE_CHARS).collect(),
            };
            match files.last_mut() {
                Some(f) if f.path == path => f.lines.push(entry),
                _ => files.push(GrepFile {
                    path: path.clone(),
                    lines: vec![entry],
                }),
            }
            if rest.is_empty() {
                next = Next::Path;
            } else {
                path = rest.get(prefix..).unwrap_or(rest).to_string();
                next = Next::Line;
            }
            true
        },
    )?;
    files.sort_by(|a, b| a.path.as_bytes().cmp(b.path.as_bytes()));
    Ok(GrepResult {
        files,
        truncated: truncated || timed_out,
    })
}

/// Appends to the text of a line, keeping at most what `MAX_GREP_LINE_CHARS` can show (plus the
/// `\r` that is dropped).
fn push_text(text: &mut String, more: &str) {
    if text.len() <= MAX_GREP_LINE_CHARS * 4 {
        text.push_str(more);
    }
}

/// The git pathspecs of one VS Code style glob: `:(glob)` (and `exclude`), with what a folder
/// holds and brace alternatives (`*.{ts,tsx}`) expanded.
fn pathspecs(glob: &str, exclude: bool) -> Result<Vec<String>, GitError> {
    let magic = if exclude {
        ":(glob,exclude)"
    } else {
        ":(glob)"
    };
    let mut out = Vec::new();
    for g in expand_braces(glob.trim())? {
        let anchored = g.starts_with('/') || g.starts_with("./");
        let g = g.trim_start_matches("./").trim_start_matches('/');
        let g = g.trim_end_matches('/');
        if g.is_empty() {
            continue;
        }
        let base = if anchored || g.contains('/') || g.starts_with("**") {
            g.to_string()
        } else {
            format!("**/{g}")
        };
        out.push(format!("{magic}{base}"));
        if !base.ends_with("**") {
            out.push(format!("{magic}{base}/**"));
        }
    }
    Ok(out)
}

/// `a.{ts,tsx}` -> `a.ts`, `a.tsx`. An unbalanced brace stays as it is. More than
/// `MAX_BRACE_EXPANSIONS` alternatives is refused.
fn expand_braces(glob: &str) -> Result<Vec<String>, GitError> {
    let too_many = || {
        GitError::Invalid(format!(
            "Too many {{...}} alternatives in {glob:?} (at most {MAX_BRACE_EXPANSIONS})."
        ))
    };
    let mut todo: VecDeque<String> = VecDeque::from([glob.to_string()]);
    let mut out = Vec::new();
    while let Some(g) = todo.pop_front() {
        let Some((open, close, commas)) = first_group(&g) else {
            out.push(g);
            continue;
        };
        let (head, tail) = (&g[..open], &g[close + 1..]);
        let mut starts = vec![open + 1];
        starts.extend(commas.iter().map(|c| c + 1));
        let mut ends = commas;
        ends.push(close);
        for (a, b) in starts.into_iter().zip(ends) {
            todo.push_back(format!("{head}{}{tail}", &g[a..b]));
        }
        if todo.len() + out.len() > MAX_BRACE_EXPANSIONS {
            return Err(too_many());
        }
    }
    Ok(out)
}

/// The first `{...}` of a glob: where it opens and closes, and its top-level commas. None when
/// there is no brace or it is not closed.
fn first_group(glob: &str) -> Option<(usize, usize, Vec<usize>)> {
    let open = glob.find('{')?;
    let mut depth = 0usize;
    let mut commas = Vec::new();
    for (i, c) in glob.char_indices().skip_while(|(i, _)| *i < open) {
        match c {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return Some((open, i, commas));
                }
            }
            ',' if depth == 1 => commas.push(i),
            _ => {}
        }
    }
    None
}

/// Parses `git ls-tree -r -z --long`: `<mode> SP <type> SP <oid> SP+ <size> TAB <path> NUL`.
pub fn parse_ls_tree(text: &str) -> Result<Vec<RevTreeFile>, GitError> {
    let mut out = Vec::new();
    for rec in text.split('\0').filter(|r| !r.is_empty()) {
        let (meta, path) = rec
            .split_once('\t')
            .ok_or_else(|| GitError::Parse(format!("ls-tree record: {rec:?}")))?;
        let mut parts = meta.split_whitespace();
        let mode = parts.next().unwrap_or_default();
        let kind = parts.next().unwrap_or_default();
        let _oid = parts.next();
        let size = parts.next().and_then(|s| s.parse::<u64>().ok());
        let kind = match (kind, mode) {
            ("commit", _) => TreeEntryKind::Submodule,
            ("blob", "120000") => TreeEntryKind::Symlink,
            ("blob", _) => TreeEntryKind::File,
            _ => continue,
        };
        out.push(RevTreeFile {
            path: path.to_string(),
            kind,
            size,
            local: TreeLocalState::Same,
        });
    }
    Ok(out)
}

/// Parses `git diff --name-status -z --no-renames`: `<code> NUL <path> NUL`, repeated.
fn parse_name_status(text: &str) -> Result<Vec<(char, String)>, GitError> {
    let mut out = Vec::new();
    let mut it = text.split('\0');
    while let Some(code) = it.next() {
        if code.is_empty() {
            continue;
        }
        let path = it
            .next()
            .ok_or_else(|| GitError::Parse("name-status: missing path".into()))?;
        let c = code.chars().next().unwrap_or('M');
        out.push((c, path.to_string()));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_blobs_links_and_submodules() {
        let text = "100644 blob 1111111111111111111111111111111111111111      12\ta b.txt\0\
                    120000 blob 2222222222222222222222222222222222222222       5\tlink\0\
                    160000 commit 3333333333333333333333333333333333333333       -\tsub\0";
        let f = parse_ls_tree(text).expect("parse");
        assert_eq!(f.len(), 3);
        assert_eq!(f[0].path, "a b.txt");
        assert_eq!(f[0].kind, TreeEntryKind::File);
        assert_eq!(f[0].size, Some(12));
        assert_eq!(f[1].kind, TreeEntryKind::Symlink);
        assert_eq!(f[2].kind, TreeEntryKind::Submodule);
        assert_eq!(f[2].size, None);
    }

    #[test]
    fn globs_become_pathspecs() {
        assert_eq!(
            pathspecs("*.ts", false).unwrap(),
            vec![":(glob)**/*.ts", ":(glob)**/*.ts/**"]
        );
        assert_eq!(pathspecs("src/**", false).unwrap(), vec![":(glob)src/**"]);
        assert_eq!(
            pathspecs("/docs/", true).unwrap(),
            vec![":(glob,exclude)docs", ":(glob,exclude)docs/**"]
        );
        assert_eq!(
            pathspecs("*.{ts,tsx}", false)
                .unwrap()
                .into_iter()
                .filter(|p| !p.ends_with("/**"))
                .collect::<Vec<_>>(),
            vec![":(glob)**/*.ts", ":(glob)**/*.tsx"]
        );
        assert!(pathspecs("  ", false).unwrap().is_empty());
    }

    #[test]
    fn expands_nested_braces() {
        assert_eq!(
            expand_braces("a{b,c{d,e}}f").unwrap(),
            vec!["abf", "acdf", "acef"]
        );
        assert_eq!(expand_braces("a{b").unwrap(), vec!["a{b"]);
        assert_eq!(expand_braces("{a,b}{c,d}").unwrap().len(), 4);
    }

    #[test]
    fn refuses_a_brace_explosion() {
        // 2^30 alternatives if expanded: it must stop at the cap, fast
        let bomb = "{a,b}".repeat(30);
        assert!(matches!(expand_braces(&bomb), Err(GitError::Invalid(_))));
        assert_eq!(expand_braces(&"{a,b}".repeat(8)).unwrap().len(), 256);
        assert!(expand_braces(&"{a,b}".repeat(9)).is_err());
    }

    #[test]
    fn parses_name_status() {
        let v = parse_name_status("M\0a.txt\0D\0b c\0A\0new\0").expect("parse");
        assert_eq!(
            v,
            vec![
                ('M', "a.txt".into()),
                ('D', "b c".into()),
                ('A', "new".into())
            ]
        );
    }
}
