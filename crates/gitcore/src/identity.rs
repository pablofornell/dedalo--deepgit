//! The name and email git puts on commits: `user.name` and `user.email`, in the global config and in
//! the config of one repository (which wins over the global one).
//!
//! `read` returns the values of both levels and the ones git really uses (`effective`: it also
//! counts the system config, `include` files and `includeIf` rules). `set` writes one level; an
//! empty value removes the key. It never writes anything else.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::GitError;
use crate::model::RepoInfo;
use crate::runner::Git;

/// `git config --unset-all` exits with 5 when the key is not there; that is a success for us.
const KEY_NOT_FOUND: i32 = 5;
/// `git config --get-regexp` exits with 1 when nothing matches.
const NO_MATCH: i32 = 1;

/// A name and an email. A key that is not set (or is empty) is `None`.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IdentityValues {
    pub name: Option<String>,
    pub email: Option<String>,
}

/// What `identity_get` returns.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    /// `git config --global`.
    pub global: IdentityValues,
    /// `git config --local` of the repository; empty when no repository was asked for.
    pub local: IdentityValues,
    /// What git uses for a commit made there: local, else global, else system.
    pub effective: IdentityValues,
}

/// Which config file `set` writes.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum IdentityScope {
    Global,
    Local,
}

/// A folder to run the global reads and writes in: git needs one that exists, and it does not matter which.
fn neutral_dir() -> PathBuf {
    std::env::temp_dir()
}

/// Reads `user.name` and `user.email` at one level (`scope` is `--global`, `--local`, or `None` for
/// every level together, the way git resolves them). `dir` is where git runs.
fn read_level(
    git: &Git,
    dir: &Path,
    repo_id: Option<&str>,
    scope: Option<&str>,
) -> Result<IdentityValues, GitError> {
    let mut args = vec!["config"];
    args.extend(scope);
    // One file (global, local) is read as written, without its includes: that is the value a save changes. Only the
    // effective value (no scope) follows includes, so the UI can tell when git uses a value from somewhere else.
    if scope.is_none() {
        args.push("--includes");
    }
    args.extend(["-z", "--get-regexp", r"^user\.(name|email)$"]);
    let out = git.run_ok(dir, repo_id, &args, false, None, &[NO_MATCH])?;
    Ok(parse_values(&out.stdout))
}

/// Parses the `-z` output of `git config --get-regexp`: records `key\nvalue\0`. When a key appears
/// more than once the last one wins, as in git. Blank values count as not set.
fn parse_values(text: &str) -> IdentityValues {
    let mut values = IdentityValues::default();
    for record in text.split('\0').filter(|r| !r.is_empty()) {
        let Some((key, value)) = record.split_once('\n') else {
            // `[user] name` with no `=`: git reads it as true, there is no text to show
            continue;
        };
        let value = Some(value.trim().to_string()).filter(|v| !v.is_empty());
        match key.to_ascii_lowercase().as_str() {
            "user.name" => values.name = value,
            "user.email" => values.email = value,
            _ => {}
        }
    }
    values
}

/// The global, local and effective name and email. `repo` is the repository the answer is for
/// (`None`: only the global and system config count, and `local` is empty).
pub fn read(git: &Git, repo: Option<&RepoInfo>) -> Result<Identity, GitError> {
    let neutral = neutral_dir();
    let global = read_level(git, &neutral, None, Some("--global"))?;
    match repo {
        Some(r) => {
            let dir = Path::new(&r.path);
            Ok(Identity {
                global,
                local: read_level(git, dir, Some(&r.id), Some("--local"))?,
                effective: read_level(git, dir, Some(&r.id), None)?,
            })
        }
        None => Ok(Identity {
            effective: read_level(git, &neutral, None, None)?,
            global,
            local: IdentityValues::default(),
        }),
    }
}

/// The value to write, or `None` to remove the key (blank). Refuses text git cannot keep on one line.
fn clean(what: &str, value: &str) -> Result<Option<String>, GitError> {
    let value = value.trim();
    if value.chars().any(char::is_control) {
        return Err(GitError::Invalid(format!(
            "The {what} cannot contain a line break or a control character."
        )));
    }
    Ok(Some(value.to_string()).filter(|v| !v.is_empty()))
}

/// Sets the name and/or the email at `scope`, then returns `read(git, repo)`. A field that is `None`
/// is left as it is; a blank one removes the key (a key that is not there is fine). Both values are
/// checked before anything is written. `Local` needs `repo`. `repo` also says which repository the
/// returned `Identity` is for. git has the last word on a value: its error is returned as it is.
pub fn set(
    git: &Git,
    scope: IdentityScope,
    repo: Option<&RepoInfo>,
    name: Option<&str>,
    email: Option<&str>,
) -> Result<Identity, GitError> {
    let name = name.map(|v| clean("name", v)).transpose()?;
    let email = email.map(|v| clean("email", v)).transpose()?;
    let (flag, dir, repo_id) = match (scope, repo) {
        (IdentityScope::Local, None) => {
            return Err(GitError::Invalid(
                "Choose a repository to set its own name and email.".into(),
            ))
        }
        (IdentityScope::Local, Some(r)) => ("--local", PathBuf::from(&r.path), Some(r.id.as_str())),
        (IdentityScope::Global, _) => ("--global", neutral_dir(), None),
    };
    for (key, value) in [("user.name", name), ("user.email", email)] {
        match value {
            None => {}
            Some(None) => {
                git.run_ok(
                    &dir,
                    repo_id,
                    &["config", flag, "--unset-all", key],
                    true,
                    None,
                    &[KEY_NOT_FOUND],
                )?;
            }
            Some(Some(v)) => {
                git.run(&dir, repo_id, &["config", flag, key, &v], true)?;
            }
        }
    }
    read(git, repo)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_nul_separated_records_and_the_last_value_wins() {
        let v = parse_values(
            "user.name\nAda Lovelace\0user.email\nada@example.com\0user.name\n  Ada  \0",
        );
        assert_eq!(v.name.as_deref(), Some("Ada"));
        assert_eq!(v.email.as_deref(), Some("ada@example.com"));
    }

    #[test]
    fn blank_and_valueless_keys_are_not_set() {
        assert_eq!(parse_values(""), IdentityValues::default());
        assert_eq!(
            parse_values("user.name\n\0user.email\0"),
            IdentityValues::default()
        );
    }

    #[test]
    fn clean_trims_blanks_and_refuses_control_characters() {
        assert_eq!(clean("name", "  Ada ").unwrap().as_deref(), Some("Ada"));
        assert_eq!(clean("name", "   ").unwrap(), None);
        assert!(clean("name", "Ada\nLovelace").is_err());
        assert!(clean("email", "a@b\0c").is_err());
    }
}
