//! `user.name` and `user.email`: read and write at the global and the repository level, in a temp home
//! so the config of the person who runs the tests is never touched.

mod common;

use common::*;
use gitcore::identity::{self, IdentityScope};
use gitcore::{ApiError, Git, GitError};

/// A git runner that sees only the config of a temp home: no system config, no `XDG_CONFIG_HOME`.
fn git_at_home(home: &std::path::Path) -> Git {
    git()
        .with_env("HOME", home)
        .with_env("XDG_CONFIG_HOME", "")
        .with_env("GIT_CONFIG_NOSYSTEM", "1")
        .with_env("GIT_CONFIG_GLOBAL", home.join(".gitconfig"))
        .with_env("GIT_CONFIG_SYSTEM", "")
}

#[test]
fn nothing_is_set_in_a_fresh_home() {
    let home = tempfile::tempdir().unwrap();
    let g = git_at_home(home.path());
    let id = identity::read(&g, None).unwrap();
    assert_eq!(id, identity::Identity::default());
}

#[test]
fn global_values_are_written_read_and_removed() {
    let home = tempfile::tempdir().unwrap();
    let g = git_at_home(home.path());

    let id = identity::set(
        &g,
        IdentityScope::Global,
        None,
        Some("  Ada Lovelace "),
        Some("ada@example.com"),
    )
    .unwrap();
    assert_eq!(id.global.name.as_deref(), Some("Ada Lovelace"));
    assert_eq!(id.global.email.as_deref(), Some("ada@example.com"));
    assert_eq!(id.effective, id.global);
    assert_eq!(id.local, Default::default());
    let file = std::fs::read_to_string(home.path().join(".gitconfig")).unwrap();
    assert!(file.contains("name = Ada Lovelace"), "{file}");

    // a field that is None stays as it is
    let id = identity::set(&g, IdentityScope::Global, None, Some("Ada"), None).unwrap();
    assert_eq!(id.global.name.as_deref(), Some("Ada"));
    assert_eq!(id.global.email.as_deref(), Some("ada@example.com"));

    // a blank value removes the key; removing a key that is not there is fine
    let id = identity::set(&g, IdentityScope::Global, None, Some(""), Some("   ")).unwrap();
    assert_eq!(id.global, Default::default());
    identity::set(&g, IdentityScope::Global, None, Some(""), Some("")).unwrap();
}

#[test]
fn removing_a_key_when_there_is_no_config_file_is_fine() {
    let home = tempfile::tempdir().unwrap();
    let g = git_at_home(home.path());
    assert!(!home.path().join(".gitconfig").exists());
    identity::set(&g, IdentityScope::Global, None, Some(""), Some("")).unwrap();
}

#[test]
fn a_value_that_starts_with_a_dash_is_a_value_not_an_option() {
    let home = tempfile::tempdir().unwrap();
    let g = git_at_home(home.path());
    let id = identity::set(&g, IdentityScope::Global, None, Some("-x Ada"), None).unwrap();
    assert_eq!(id.global.name.as_deref(), Some("-x Ada"));
}

#[test]
fn the_repository_value_wins_and_clearing_it_goes_back_to_the_global_one() {
    let home = tempfile::tempdir().unwrap();
    let g = git_at_home(home.path());
    let repo = TestRepo::new();
    // `TestRepo` sets its own user.name / user.email: start from a repo without them
    repo.sh(&["config", "--unset", "user.name"]);
    repo.sh(&["config", "--unset", "user.email"]);

    identity::set(
        &g,
        IdentityScope::Global,
        Some(&repo.info),
        Some("Global Gina"),
        Some("gina@example.com"),
    )
    .unwrap();
    let id = identity::read(&g, Some(&repo.info)).unwrap();
    assert_eq!(id.local, Default::default());
    assert_eq!(id.effective.name.as_deref(), Some("Global Gina"));

    let id = identity::set(
        &g,
        IdentityScope::Local,
        Some(&repo.info),
        Some("Work Gina"),
        Some("gina@work.example"),
    )
    .unwrap();
    assert_eq!(id.local.name.as_deref(), Some("Work Gina"));
    assert_eq!(id.global.name.as_deref(), Some("Global Gina"));
    assert_eq!(id.effective.name.as_deref(), Some("Work Gina"));
    assert_eq!(id.effective.email.as_deref(), Some("gina@work.example"));
    // the value is in the config of the repository, not in the global file
    assert_eq!(
        repo.sh(&["config", "--local", "user.email"]),
        "gina@work.example"
    );

    // clearing only the email override: the name override stays
    let id = identity::set(&g, IdentityScope::Local, Some(&repo.info), None, Some("")).unwrap();
    assert_eq!(id.local.name.as_deref(), Some("Work Gina"));
    assert_eq!(id.local.email, None);
    assert_eq!(id.effective.email.as_deref(), Some("gina@example.com"));
}

#[test]
fn a_local_write_needs_a_repository_and_bad_text_writes_nothing() {
    let home = tempfile::tempdir().unwrap();
    let g = git_at_home(home.path());

    let err = identity::set(&g, IdentityScope::Local, None, Some("Ada"), None).unwrap_err();
    assert!(matches!(err, GitError::Invalid(_)), "{err:?}");

    // the email is refused, so the valid name is not written either
    let err =
        identity::set(&g, IdentityScope::Global, None, Some("Ada"), Some("a@b\nc")).unwrap_err();
    assert!(matches!(err, GitError::Invalid(_)), "{err:?}");
    assert_eq!(identity::read(&g, None).unwrap(), Default::default());
}

#[test]
fn the_effective_identity_follows_include_if_rules() {
    let home = tempfile::tempdir().unwrap();
    let g = git_at_home(home.path());
    let repo = TestRepo::new();
    repo.sh(&["config", "--unset", "user.name"]);
    repo.sh(&["config", "--unset", "user.email"]);
    // The .git folder as git itself sees it: on Windows the temp path of the test can be a short 8.3 name or differ in
    // case from what git resolves, so the path is asked from git and matched without case (`gitdir/i`). Forward
    // slashes: git reads a backslash in a config value as an escape.
    let dir = repo
        .sh(&["rev-parse", "--absolute-git-dir"])
        .trim()
        .replace('\\', "/");
    std::fs::write(
        home.path().join(".gitconfig"),
        format!("[user]\n\tname = Home\n[includeIf \"gitdir/i:{dir}\"]\n\tpath = work.cfg\n"),
    )
    .unwrap();
    std::fs::write(
        home.path().join("work.cfg"),
        "[user]\n\tname = Work\n\temail = me@work.example\n",
    )
    .unwrap();

    let id = identity::read(&g, Some(&repo.info)).unwrap();
    assert_eq!(id.global.name.as_deref(), Some("Home"));
    assert_eq!(id.local, Default::default());
    assert_eq!(id.effective.name.as_deref(), Some("Work"));
    assert_eq!(id.effective.email.as_deref(), Some("me@work.example"));
}

#[test]
fn a_commit_without_identity_gets_a_message_that_says_so() {
    let home = tempfile::tempdir().unwrap();
    let g = git_at_home(home.path());
    let repo = TestRepo::new();
    repo.sh(&["config", "--unset", "user.name"]);
    repo.sh(&["config", "--unset", "user.email"]);
    repo.write("a.txt", "x\n");
    repo.sh(&["add", "a.txt"]);
    // no identity in any config, and the host cannot give git a usable one
    let g = g
        .with_env("GIT_AUTHOR_NAME", "")
        .with_env("GIT_AUTHOR_EMAIL", "")
        .with_env("GIT_COMMITTER_NAME", "")
        .with_env("GIT_COMMITTER_EMAIL", "");
    let err = g
        .run(repo.path(), None, &["commit", "-m", "x"], true)
        .unwrap_err();
    let api: ApiError = err.into();
    assert!(api.message.contains("name and email"), "{}", api.message);
}
