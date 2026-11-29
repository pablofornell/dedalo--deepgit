//! Path-limited commit (`ops::commit_paths`, used by the quick editor): only the named files go into
//! the commit, other staged files stay staged.

mod common;

use common::*;
use gitcore::{ops, status, GitError, MergeMode, MergeOpts};

const SIGNOFF: &str = "Signed-off-by: Test <test@example.com>";

fn paths(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

fn stage_file(r: &TestRepo, name: &str, content: &str) {
    r.write(name, content);
    r.sh(&["add", name]);
}

fn body(r: &TestRepo) -> String {
    r.sh(&["log", "-1", "--format=%B"])
}

#[test]
fn commits_only_that_file_and_keeps_other_staged_files() {
    let r = TestRepo::new();
    let g = git();
    r.commit_file("app.properties", "port=1\n", "init");
    r.commit_file("other.txt", "x\n", "other");
    // the file to commit is changed but not staged; two other files are already staged
    r.write("app.properties", "port=2\n");
    stage_file(&r, "other.txt", "y\n");
    stage_file(&r, "new.txt", "n\n");

    let res = ops::commit_paths(
        &g,
        &r.info,
        "Change the port",
        false,
        &paths(&["app.properties"]),
    )
    .unwrap();

    assert!(res.ok && !res.conflicts);
    assert_eq!(r.sh(&["log", "-1", "--format=%s"]), "Change the port");
    assert_eq!(
        r.sh(&["show", "--name-only", "--format=", "HEAD"]),
        "app.properties"
    );
    assert_eq!(r.sh(&["show", "HEAD:app.properties"]), "port=2");
    // the other files are still staged, not committed
    let t = status::working_tree(&g, &r.info).unwrap();
    let mut staged: Vec<_> = t.staged.iter().map(|f| f.path.as_str()).collect();
    staged.sort_unstable();
    assert_eq!(staged, ["new.txt", "other.txt"]);
    assert!(t.unstaged.is_empty());
}

#[test]
fn commits_a_new_file_that_was_added() {
    let r = TestRepo::new();
    let g = git();
    r.commit_file("a", "1\n", "init");
    stage_file(&r, "added.txt", "hi\n");
    stage_file(&r, "a", "2\n");
    ops::commit_paths(&g, &r.info, "Add file", false, &paths(&["added.txt"])).unwrap();
    assert_eq!(
        r.sh(&["show", "--name-only", "--format=", "HEAD"]),
        "added.txt"
    );
    assert_eq!(status::working_tree(&g, &r.info).unwrap().staged.len(), 1);
}

#[test]
fn adds_the_sign_off_once() {
    let r = TestRepo::new();
    let g = git();
    r.commit_file("a", "1\n", "init");
    r.write("a", "2\n");
    ops::commit_paths(&g, &r.info, "Change a", true, &paths(&["a"])).unwrap();
    assert_eq!(body(&r), format!("Change a\n\n{SIGNOFF}"));
    r.write("a", "3\n");
    let own = format!("Change a again\n\n{SIGNOFF}");
    ops::commit_paths(&g, &r.info, &own, true, &paths(&["a"])).unwrap();
    assert_eq!(body(&r).matches(SIGNOFF).count(), 1);
}

#[test]
fn refuses_bad_input_and_an_unchanged_file() {
    let r = TestRepo::new();
    let g = git();
    r.commit_file("a", "1\n", "init");
    let before = r.head();
    assert!(matches!(
        ops::commit_paths(&g, &r.info, "m", false, &[]),
        Err(GitError::Invalid(_))
    ));
    assert!(matches!(
        ops::commit_paths(&g, &r.info, "m", false, &paths(&["../x"])),
        Err(GitError::Invalid(_))
    ));
    // nothing changed in the file: git has nothing to commit
    assert!(ops::commit_paths(&g, &r.info, "m", false, &paths(&["a"])).is_err());
    assert_eq!(r.head(), before);
}

#[test]
fn is_refused_during_a_merge() {
    let r = TestRepo::new();
    let g = git();
    r.commit_file("c.txt", "base\n", "base");
    r.sh(&["checkout", "-q", "-b", "other"]);
    r.commit_file("c.txt", "other\n", "other");
    r.sh(&["checkout", "-q", "main"]);
    r.commit_file("c.txt", "main\n", "main");
    let o = MergeOpts {
        mode: MergeMode::NoFf,
        ..MergeOpts::default()
    };
    let _ = ops::merge(&g, &r.info, "other", &o);
    r.write("c.txt", "resolved\n");
    r.sh(&["add", "c.txt"]);
    let before = r.head();
    assert!(ops::commit_paths(&g, &r.info, "m", false, &paths(&["c.txt"])).is_err());
    assert_eq!(r.head(), before);
}

fn tree(r: &TestRepo) -> Vec<String> {
    r.sh(&["ls-tree", "-r", "--name-only", "HEAD"])
        .lines()
        .map(str::to_string)
        .collect()
}

/// A pre-commit hook that refuses every commit.
fn refuse_commits(r: &TestRepo) {
    let hooks = r.dir.path().join(".git").join("my-hooks");
    std::fs::create_dir_all(&hooks).unwrap();
    // the test repos turn hooks off (`core.hooksPath=/dev/null`); this one has its own folder
    r.sh(&["config", "core.hooksPath", hooks.to_str().unwrap()]);
    let hook = hooks.join("pre-commit");
    std::fs::write(&hook, "#!/bin/sh\nexit 1\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
}

#[test]
fn a_staged_rename_is_committed_as_a_rename_from_either_side() {
    for edited in ["b.txt", "a.txt"] {
        let r = TestRepo::new();
        let g = git();
        r.commit_file("a.txt", "one\ntwo\nthree\nfour\n", "init");
        r.commit_file("keep.txt", "k\n", "keep");
        r.sh(&["mv", "a.txt", "b.txt"]);
        r.write("b.txt", "one\ntwo\nthree\nfour\nfive\n");
        stage_file(&r, "keep.txt", "k2\n");
        ops::commit_paths(&g, &r.info, "Rename", false, &paths(&[edited])).unwrap();
        // the old name is gone from the tree, the new one is there with the edit
        assert_eq!(tree(&r), ["b.txt", "keep.txt"], "{edited}");
        assert_eq!(
            r.sh(&["show", "HEAD:b.txt"]),
            "one\ntwo\nthree\nfour\nfive",
            "{edited}"
        );
        // the unrelated staged file stays staged
        let staged: Vec<_> = status::working_tree(&g, &r.info)
            .unwrap()
            .staged
            .into_iter()
            .map(|f| f.path)
            .collect();
        assert_eq!(staged, ["keep.txt"], "{edited}");
    }
}

#[test]
fn a_tracked_file_is_committed_without_touching_the_index_first() {
    let r = TestRepo::new();
    let g = git();
    r.commit_file("a", "1\n", "init");
    r.write("a", "2\n");
    // a failing hook: the commit is refused and the index must be as it was
    refuse_commits(&r);
    let before = r.head();
    assert!(ops::commit_paths(&g, &r.info, "m", false, &paths(&["a"])).is_err());
    assert_eq!(r.head(), before);
    let t = status::working_tree(&g, &r.info).unwrap();
    assert!(t.staged.is_empty());
    assert_eq!(t.unstaged.len(), 1);
}

#[test]
fn an_untracked_file_is_added_and_unstaged_again_when_the_commit_fails() {
    let r = TestRepo::new();
    let g = git();
    r.commit_file("a", "1\n", "init");
    r.write("new.txt", "n\n");
    ops::commit_paths(&g, &r.info, "Add new", false, &paths(&["new.txt"])).unwrap();
    assert_eq!(tree(&r), ["a", "new.txt"]);

    r.write("other.txt", "o\n");
    refuse_commits(&r);
    assert!(ops::commit_paths(&g, &r.info, "m", false, &paths(&["other.txt"])).is_err());
    let t = status::working_tree(&g, &r.info).unwrap();
    assert!(t.staged.is_empty(), "the add was undone");
    assert_eq!(t.unstaged.len(), 1);
}
