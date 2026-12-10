//! The files of one revision, as a clean clone would have them (`git ls-tree -r`), compared with
//! the worktree. Used by "Remote files": the tree of `origin/main` without the untracked and
//! ignored files of the disk, with a mark on each file that is not the same on the disk.

use std::collections::HashMap;
use std::path::Path;

use crate::error::{check_name, GitError};
use crate::files::{IgnoredEntries, MAX_LISTED_FILES};
use crate::model::{
    LocalOnlyFile, LocalOnlyKind, RevTree, RevTreeFile, TreeEntryKind, TreeLocalState,
};
use crate::runner::Git;
use crate::RepoInfo;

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
    check_name("revision", rev)?;
    let rev = rev.trim();
    if rev.is_empty() {
        return Err(GitError::Invalid("no revision given".into()));
    }
    let root = Path::new(&repo.path);
    let id = Some(repo.id.as_str());

    let spec = format!("{rev}^{{commit}}");
    let resolved = git.run_unchecked(
        root,
        id,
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
    let oid = resolved.stdout.trim().to_string();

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
