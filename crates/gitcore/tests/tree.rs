mod common;

use common::*;
use gitcore::tree::rev_tree;
use gitcore::{GitError, LocalOnlyKind, TreeEntryKind, TreeLocalState};

#[test]
fn lists_the_clean_tree_and_marks_what_the_disk_has_different() {
    let repo = TestRepo::new();
    repo.commit_file("a.txt", "one\n", "a");
    repo.commit_file("b.txt", "two\n", "b");
    repo.commit_file("dir/c.txt", "three\n", "c");
    repo.commit_file(".gitignore", "build/\n*.log\n", "ignore");
    repo.sh(&["branch", "clean"]);

    repo.write("a.txt", "one changed\n");
    std::fs::remove_file(repo.path().join("b.txt")).expect("rm");
    repo.write("untracked.txt", "u\n");
    repo.write("build/out.o", "x");
    repo.write("build/deep/more.o", "x");
    repo.write("debug.log", "x");
    repo.write("staged.txt", "s\n");
    repo.sh(&["add", "staged.txt"]);

    let t = rev_tree(&git(), &repo.info, "clean").expect("tree");
    assert_eq!(t.oid, repo.sh(&["rev-parse", "clean"]));
    assert!(!t.truncated);

    let files: Vec<(&str, TreeLocalState)> =
        t.files.iter().map(|f| (f.path.as_str(), f.local)).collect();
    assert_eq!(
        files,
        vec![
            (".gitignore", TreeLocalState::Same),
            ("a.txt", TreeLocalState::Modified),
            ("b.txt", TreeLocalState::Missing),
            ("dir/c.txt", TreeLocalState::Same),
        ]
    );
    assert!(t.files.iter().all(|f| f.kind == TreeEntryKind::File));
    assert_eq!(t.files[1].size, Some(4));

    let local: Vec<(&str, LocalOnlyKind)> = t
        .local_only
        .iter()
        .map(|f| (f.path.as_str(), f.kind))
        .collect();
    assert_eq!(
        local,
        vec![
            ("build/", LocalOnlyKind::Ignored),
            ("debug.log", LocalOnlyKind::Ignored),
            ("staged.txt", LocalOnlyKind::Added),
            ("untracked.txt", LocalOnlyKind::Untracked),
        ]
    );
}

#[test]
fn a_file_committed_after_the_revision_is_local_only() {
    let repo = TestRepo::new();
    repo.commit_file("a.txt", "one\n", "a");
    repo.sh(&["branch", "old"]);
    repo.commit_file("later.txt", "new\n", "later");

    let t = rev_tree(&git(), &repo.info, "old").expect("tree");
    assert_eq!(t.files.len(), 1);
    assert_eq!(t.local_only.len(), 1);
    assert_eq!(t.local_only[0].path, "later.txt");
    assert_eq!(t.local_only[0].kind, LocalOnlyKind::Added);
}

#[test]
fn an_unknown_revision_is_refused_with_a_clear_message() {
    let repo = TestRepo::new();
    repo.commit_file("a.txt", "one\n", "a");
    match rev_tree(&git(), &repo.info, "origin/nope") {
        Err(GitError::Invalid(m)) => assert!(m.contains("origin/nope"), "{m}"),
        other => panic!("expected Invalid, got {other:?}"),
    }
    assert!(matches!(
        rev_tree(&git(), &repo.info, "--all"),
        Err(GitError::Invalid(_))
    ));
}
