//! History of one file across its whole life, renames included (`git log --follow`).

use std::path::Path;

use crate::error::GitError;
use crate::model::*;
use crate::ops::check_rel;
use crate::runner::Git;

/// Commits per page when the caller asks for none.
pub const DEFAULT_PAGE: u32 = 200;
/// The largest page `file_history` returns.
pub const MAX_PAGE: u32 = 1000;

/// A record starts with SOH so it is easy to tell from the name-status tokens that follow it; the
/// fields are NUL separated (`-z`), as no field can hold a NUL.
const FORMAT: &str = "--format=%x01%H%x00%an%x00%ae%x00%at%x00%s";
const HEADER_FIELDS: usize = 5;

/// The commits of the current branch (HEAD) that touched `path`, newest first, following renames
/// back to where the file was first added. `skip` / `limit` page the list (`limit` 0 means
/// `DEFAULT_PAGE`, capped at `MAX_PAGE`); `has_more` tells when older commits are left. A path
/// that is unknown has no entries. Each entry carries the path the file had in that commit.
///
/// `--skip` cannot page a `--follow` walk (it counts the commits walked, not the ones listed, so
/// pages overlap), and resuming from the last commit's parent would lose a side branch that was
/// merged in. So every call walks from HEAD with `--max-count = skip + limit + 1` and drops the
/// first `skip` entries: exact, and the cost grows with the depth of the page.
///
/// Merge commits are listed (`--diff-merges=dense-combined`) only when they changed the file
/// beyond what their parents had, for example a conflict resolution; their diff is against the
/// first parent. A merge that took the file unchanged from one parent is left out, as `git log`
/// does.
pub fn file_history(
    git: &Git,
    repo: &RepoInfo,
    path: &str,
    skip: u32,
    limit: u32,
) -> Result<FileHistory, GitError> {
    check_rel(path)?;
    let path = path.trim_end_matches('/');
    if path.is_empty() {
        return Err(GitError::Invalid("no file given".into()));
    }
    let root = Path::new(&repo.path);
    // A repository with no commit has no history.
    let head = git.run_unchecked(
        root,
        Some(&repo.id),
        &["rev-parse", "-q", "--verify", "HEAD^{commit}"],
        false,
        None,
    )?;
    if head.code != 0 {
        return Ok(FileHistory {
            entries: Vec::new(),
            has_more: false,
        });
    }

    let limit = if limit == 0 { DEFAULT_PAGE } else { limit }.min(MAX_PAGE);
    // One more than asked: its presence is the `has_more` flag.
    let want = skip as usize + limit as usize + 1;
    // `--max-count` counts the commits git lists, and git also lists a few merges that have no
    // change of this file to show (they are not entries). Ask for more until `want` entries are
    // in, or the walk is over.
    let mut count = want;
    let mut all;
    loop {
        let count_arg = format!("--max-count={count}");
        let args = [
            "--literal-pathspecs",
            "log",
            "--follow",
            "-z",
            "-M",
            "--name-status",
            "--no-color",
            "--no-ext-diff",
            "--diff-merges=dense-combined",
            &count_arg,
            FORMAT,
            "HEAD",
            "--",
            path,
        ];
        let out = git.run(root, Some(&repo.id), &args, false)?;
        let listed;
        (all, listed) = parse_history(&out.stdout);
        if all.len() >= want || listed < count {
            break;
        }
        count = count.saturating_mul(2);
    }
    let has_more = all.len() > skip as usize + limit as usize;
    let entries: Vec<FileHistoryEntry> = all
        .into_iter()
        .skip(skip as usize)
        .take(limit as usize)
        .collect();
    Ok(FileHistory { entries, has_more })
}

/// The entries of the output and how many commits it lists (more than the entries when git lists a
/// merge with no change of the file to show).
fn parse_history(text: &str) -> (Vec<FileHistoryEntry>, usize) {
    // Group the NUL tokens by record: a token that starts with SOH and an oid opens one.
    let tokens: Vec<&str> = text.split('\0').collect();
    let starts: Vec<usize> = tokens
        .iter()
        .enumerate()
        .filter(|(_, t)| t.strip_prefix('\u{1}').is_some_and(is_oid))
        .map(|(i, _)| i)
        .collect();
    let listed = starts.len();
    let mut entries = Vec::with_capacity(starts.len());
    for (n, &start) in starts.iter().enumerate() {
        let end = starts.get(n + 1).copied().unwrap_or(tokens.len());
        let record = &tokens[start..end];
        if record.len() < HEADER_FIELDS {
            continue;
        }
        // After the subject: the status code ("\nM", or "MM" for a merge) and the paths. Empty tokens
        // before the code are separators.
        let mut rest = record[HEADER_FIELDS..]
            .iter()
            .skip_while(|t| t.trim_matches('\n').is_empty());
        let Some(code) = rest.next().map(|c| c.trim_matches('\n')) else {
            continue;
        };
        let paths: Vec<&str> = rest.copied().filter(|p| !p.is_empty()).collect();
        let Some(last) = paths.last() else { continue };
        // "R100" is a rename with its similarity; "MM" is the code of a merge.
        let single = code.chars().skip(1).all(|c| c.is_ascii_digit());
        let status = match code.chars().next() {
            Some('A') => FileStatus::Added,
            Some('D') => FileStatus::Deleted,
            Some('R') => FileStatus::Renamed,
            Some('C') => FileStatus::Copied,
            Some('T') => FileStatus::TypeChanged,
            _ => FileStatus::Modified,
        };
        // A rename or a copy lists the old path, then the new one. A merge's combined code has
        // one path.
        let old_path = (single
            && paths.len() == 2
            && matches!(status, FileStatus::Renamed | FileStatus::Copied))
        .then(|| paths[0].to_string());
        let oid = record[0].trim_start_matches('\u{1}').to_string();
        entries.push(FileHistoryEntry {
            short_oid: oid.chars().take(7).collect(),
            oid,
            author_name: record[1].to_string(),
            author_email: record[2].to_string(),
            author_time: record[3].parse().unwrap_or(0),
            subject: record[4].to_string(),
            status,
            path: (*last).to_string(),
            old_path,
        });
    }
    (entries, listed)
}

fn is_oid(t: &str) -> bool {
    (t.len() == 40 || t.len() == 64) && t.chars().all(|c| c.is_ascii_hexdigit())
}
