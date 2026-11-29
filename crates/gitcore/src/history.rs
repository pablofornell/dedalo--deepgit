//! History of one file across its whole life, renames included (`git log --follow`).

use std::path::Path;

use crate::diff::parse_name_status;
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
/// that git does not know has no entries. Each entry carries the path the file had in that commit.
///
/// A merge commit that git keeps in the list (both parents differ) has no name-status of its own:
/// it is shown as a modification of the path the file had at that point.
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
    let count_arg = format!("--max-count={}", limit + 1);
    let skip_arg = format!("--skip={skip}");
    let args = [
        "--literal-pathspecs",
        "log",
        "--follow",
        "-z",
        "-M",
        "--name-status",
        "--no-color",
        "--no-ext-diff",
        &count_arg,
        &skip_arg,
        FORMAT,
        "HEAD",
        "--",
        path,
    ];
    let out = git.run(root, Some(&repo.id), &args, false)?;
    let mut entries = parse_history(&out.stdout, path)?;
    let has_more = entries.len() > limit as usize;
    entries.truncate(limit as usize);
    Ok(FileHistory { entries, has_more })
}

fn parse_history(text: &str, requested: &str) -> Result<Vec<FileHistoryEntry>, GitError> {
    // Group the NUL tokens by record: a token that starts with SOH and an oid opens one.
    let tokens: Vec<&str> = text.split('\0').collect();
    let starts: Vec<usize> = tokens
        .iter()
        .enumerate()
        .filter(|(_, t)| t.strip_prefix('\u{1}').is_some_and(is_oid))
        .map(|(i, _)| i)
        .collect();
    let mut entries = Vec::with_capacity(starts.len());
    // The path the file has at the point of the list we are at: renames move it backwards.
    let mut current = requested.to_string();
    for (n, &start) in starts.iter().enumerate() {
        let end = starts.get(n + 1).copied().unwrap_or(tokens.len());
        let record = &tokens[start..end];
        if record.len() < HEADER_FIELDS {
            continue;
        }
        let oid = record[0].trim_start_matches('\u{1}').to_string();
        // What follows the subject is "\n<code>", the path and, for a rename, the new path.
        let rest = record[HEADER_FIELDS..].join("\0");
        let change = parse_name_status(rest.trim_start_matches('\n'))?
            .into_iter()
            .next();
        let (status, path, old_path) = match change {
            Some(c) => (c.status, c.path, c.old_path),
            None => (FileStatus::Modified, current.clone(), None),
        };
        if let Some(old) = &old_path {
            current = old.clone();
        }
        entries.push(FileHistoryEntry {
            short_oid: oid.chars().take(7).collect(),
            oid,
            author_name: record[1].to_string(),
            author_email: record[2].to_string(),
            author_time: record[3].parse().unwrap_or(0),
            subject: record[4].to_string(),
            status,
            path,
            old_path,
        });
    }
    Ok(entries)
}

fn is_oid(t: &str) -> bool {
    (t.len() == 40 || t.len() == 64) && t.chars().all(|c| c.is_ascii_hexdigit())
}
