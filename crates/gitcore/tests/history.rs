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

/// Every page of `limit` entries, joined: what a user scrolling to the end gets.
fn all_pages(repo: &TestRepo, path: &str, limit: u32) -> Vec<gitcore::FileHistoryEntry> {
    let mut out = Vec::new();
    loop {
        let page = file_history(&git(), &repo.info, path, out.len() as u32, limit).expect("page");
        out.extend(page.entries);
        if !page.has_more {
            return out;
        }
    }
}

fn subjects(v: &[gitcore::FileHistoryEntry]) -> Vec<&str> {
    v.iter().map(|e| e.subject.as_str()).collect()
}

#[test]
fn pages_do_not_repeat_commits_with_unrelated_commits_and_a_rename_on_the_boundary() {
    let repo = TestRepo::new();
    let body = |n: u32| format!("l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nversion {n}\n");
    repo.commit_file("old.txt", &body(0), "add");
    repo.commit_file("x1.txt", "x\n", "unrelated 1");
    repo.commit_file("old.txt", &body(1), "edit 1");
    repo.commit_file("x2.txt", "x\n", "unrelated 2");
    repo.sh(&["mv", "old.txt", "new.txt"]);
    repo.sh(&["commit", "-q", "-m", "rename"]);
    repo.commit_file("x3.txt", "x\n", "unrelated 3");
    repo.commit_file("new.txt", &body(2), "edit 2");
    repo.commit_file("new.txt", &body(3), "edit 3");
    repo.commit_file("x4.txt", "x\n", "unrelated 4");

    let expected = vec!["edit 3", "edit 2", "rename", "edit 1", "add"];
    for limit in [1, 2, 3, 1000] {
        let pages = all_pages(&repo, "new.txt", limit);
        assert_eq!(subjects(&pages), expected, "limit {limit}");
        // the names follow the rename across the page boundary
        assert_eq!(pages[2].status, FileStatus::Renamed);
        assert_eq!(pages[3].path, "old.txt");
        assert_eq!(pages[4].path, "old.txt");
    }
}

#[test]
fn a_side_branch_merged_in_is_paged_completely_and_a_conflict_resolution_is_listed() {
    let repo = TestRepo::new();
    // Each commit gets its own time: with equal dates (a fast machine, all in one second) `git log`
    // may list a parent before its child, and the expected order below would not hold.
    let at = |t: i64| Some(1_000 + t * 100);
    let sh_at = |args: &[&str], t: i64| sh(repo.path(), args, at(t));
    repo.commit_file_at("f", "a\nb\nc\nd\ne\nf\n", "c0", at(0));
    repo.sh(&["checkout", "-q", "-b", "side"]);
    repo.commit_file_at("f", "s1\na\nb\nc\nd\ne\nf\n", "side1", at(1));
    repo.commit_file_at("f", "s1\na\nb\nc\nd\ne\nf\ns2\n", "side2", at(2));
    repo.sh(&["checkout", "-q", "main"]);
    repo.commit_file_at("other", "o\n", "main other", at(3));
    repo.commit_file_at("f", "a\nb\nc\nd\ne\nf\nm1\n", "main f", at(4));
    // a merge whose result differs from both parents (as a conflict resolution does)
    repo.sh(&["merge", "-q", "-s", "ours", "--no-commit", "side"]);
    repo.write("f", "s1\na\nb\nc\nd\ne\nf\ns2\nm1\n");
    repo.sh(&["add", "f"]);
    sh_at(&["commit", "-q", "-m", "merge"], 5);
    // a clean merge that takes the file as one parent had it is not listed
    repo.sh(&["checkout", "-q", "-b", "other-branch", "HEAD~1"]);
    repo.commit_file_at("unrelated", "u\n", "unrelated branch", at(6));
    repo.sh(&["checkout", "-q", "main"]);
    sh_at(
        &[
            "merge",
            "-q",
            "--no-ff",
            "-m",
            "clean merge",
            "other-branch",
        ],
        7,
    );

    let expected = ["merge", "main f", "side2", "side1", "c0"];
    for limit in [1, 2, 10] {
        let pages = all_pages(&repo, "f", limit);
        assert_eq!(subjects(&pages), expected, "limit {limit}");
    }
    let all = all_pages(&repo, "f", 10);
    assert_eq!(all[0].status, FileStatus::Modified);
    assert_eq!(all[0].path, "f");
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
