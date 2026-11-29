mod common;

use common::*;
use gitcore::history::file_history;
use gitcore::{FileStatus, GitError};

fn history(repo: &TestRepo, path: &str) -> gitcore::FileHistory {
    file_history(&git(), &repo.info, path, 0, 0).expect("history")
}

#[test]
fn lists_only_the_commits_that_touched_the_file_newest_first() {
    let repo = TestRepo::new();
    let a1 = repo.commit_file_at("a.txt", "one\n", "add a", Some(1_000));
    repo.commit_file_at("other.txt", "x\n", "unrelated", Some(2_000));
    let a2 = repo.commit_file_at("a.txt", "one\ntwo\n", "change a", Some(3_000));

    let h = history(&repo, "a.txt");
    assert!(!h.has_more);
    let oids: Vec<&str> = h.entries.iter().map(|e| e.oid.as_str()).collect();
    assert_eq!(oids, vec![a2.as_str(), a1.as_str()]);
    let newest = &h.entries[0];
    assert_eq!(newest.subject, "change a");
    assert_eq!(newest.status, FileStatus::Modified);
    assert_eq!(newest.path, "a.txt");
    assert_eq!(newest.old_path, None);
    assert_eq!(newest.author_name, "Test");
    assert_eq!(newest.author_email, "test@example.com");
    assert_eq!(newest.author_time, 3_000);
    assert_eq!(newest.short_oid, a2[..7]);
    assert_eq!(h.entries[1].status, FileStatus::Added);
}

#[test]
fn follows_a_rename_and_reports_the_path_of_each_commit() {
    let repo = TestRepo::new();
    let first = repo.commit_file(
        "src/old name.txt",
        "line 1\nline 2\nline 3\nline 4\n",
        "add",
    );
    std::fs::create_dir_all(repo.path().join("lib")).expect("mkdir");
    repo.sh(&["mv", "src/old name.txt", "lib/new.txt"]);
    repo.sh(&["commit", "-q", "-m", "move it"]);
    let moved = repo.head();
    let last = repo.commit_file(
        "lib/new.txt",
        "line 1\nline 2\nline 3\nline 4\nline 5\n",
        "edit",
    );

    let h = history(&repo, "lib/new.txt");
    assert_eq!(h.entries.len(), 3);
    assert_eq!(h.entries[0].oid, last);
    assert_eq!(h.entries[0].path, "lib/new.txt");
    assert_eq!(h.entries[0].status, FileStatus::Modified);

    assert_eq!(h.entries[1].oid, moved);
    assert_eq!(h.entries[1].status, FileStatus::Renamed);
    assert_eq!(h.entries[1].path, "lib/new.txt");
    assert_eq!(h.entries[1].old_path.as_deref(), Some("src/old name.txt"));

    assert_eq!(h.entries[2].oid, first);
    assert_eq!(h.entries[2].status, FileStatus::Added);
    assert_eq!(h.entries[2].path, "src/old name.txt");
}

#[test]
fn shows_the_deletion_and_a_later_re_add() {
    let repo = TestRepo::new();
    repo.commit_file("a.txt", "one\n", "add");
    repo.sh(&["rm", "-q", "a.txt"]);
    repo.sh(&["commit", "-q", "-m", "remove"]);
    repo.commit_file("a.txt", "again\n", "add back");

    let h = history(&repo, "a.txt");
    let kinds: Vec<(FileStatus, &str)> = h
        .entries
        .iter()
        .map(|e| (e.status, e.subject.as_str()))
        .collect();
    assert_eq!(
        kinds,
        vec![
            (FileStatus::Added, "add back"),
            (FileStatus::Deleted, "remove"),
            (FileStatus::Added, "add"),
        ]
    );
}

#[test]
fn history_of_a_deleted_file_still_works() {
    let repo = TestRepo::new();
    repo.commit_file("gone.txt", "one\n", "add");
    repo.sh(&["rm", "-q", "gone.txt"]);
    repo.sh(&["commit", "-q", "-m", "remove"]);
    let h = history(&repo, "gone.txt");
    assert_eq!(h.entries.len(), 2);
    assert_eq!(h.entries[0].status, FileStatus::Deleted);
}

#[test]
fn pages_with_skip_and_limit() {
    let repo = TestRepo::new();
    for i in 0..5 {
        repo.commit_file("f.txt", &format!("v{i}\n"), &format!("edit {i}"));
    }
    let info = &repo.info;
    let p1 = file_history(&git(), info, "f.txt", 0, 2).expect("page 1");
    assert_eq!(p1.entries.len(), 2);
    assert!(p1.has_more);
    let p2 = file_history(&git(), info, "f.txt", 2, 2).expect("page 2");
    assert_eq!(p2.entries.len(), 2);
    assert!(p2.has_more);
    let p3 = file_history(&git(), info, "f.txt", 4, 2).expect("page 3");
    assert_eq!(p3.entries.len(), 1);
    assert!(!p3.has_more);
    let subjects: Vec<&str> = p1
        .entries
        .iter()
        .chain(&p2.entries)
        .chain(&p3.entries)
        .map(|e| e.subject.as_str())
        .collect();
    assert_eq!(
        subjects,
        vec!["edit 4", "edit 3", "edit 2", "edit 1", "edit 0"]
    );
}

#[test]
fn a_path_is_literal_not_a_pattern() {
    let repo = TestRepo::new();
    repo.commit_file("a1.txt", "x\n", "add a1");
    repo.commit_file("a[1].txt", "y\n", "add bracket");
    let h = history(&repo, "a[1].txt");
    assert_eq!(h.entries.len(), 1);
    assert_eq!(h.entries[0].subject, "add bracket");
}

#[test]
fn unknown_path_and_empty_repo_have_no_history() {
    let repo = TestRepo::new();
    assert!(history(&repo, "a.txt").entries.is_empty());
    repo.commit_file("b.txt", "x\n", "add b");
    let h = history(&repo, "never/existed.txt");
    assert!(h.entries.is_empty());
    assert!(!h.has_more);
}

#[test]
fn a_subject_with_odd_characters_is_kept() {
    let repo = TestRepo::new();
    repo.commit_file(
        "a.txt",
        "x\n",
        "fix: \"quotes\" and \u{e9}\u{e8} \u{1f600} tab\there",
    );
    let h = history(&repo, "a.txt");
    assert_eq!(
        h.entries[0].subject,
        "fix: \"quotes\" and \u{e9}\u{e8} \u{1f600} tab\there"
    );
}

#[test]
fn rejects_paths_outside_the_repo() {
    let repo = TestRepo::new();
    repo.commit_file("a.txt", "x\n", "add");
    for bad in ["../x", "/etc/passwd", ""] {
        match file_history(&git(), &repo.info, bad, 0, 0) {
            Err(GitError::Invalid(_)) => {}
            other => panic!("{bad:?}: expected Invalid, got {other:?}"),
        }
    }
}
