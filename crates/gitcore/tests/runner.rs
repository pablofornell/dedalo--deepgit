mod common;

use std::sync::{Arc, Mutex};

use common::*;
use gitcore::{ApiError, ConsoleEntry, Git, GitError};

#[test]
fn reports_console_entries_with_increasing_ids() {
    let r = TestRepo::new();
    r.commit_file("a", "1", "one");
    let seen: Arc<Mutex<Vec<ConsoleEntry>>> = Arc::default();
    let sink = seen.clone();
    let g = Git::new(None).with_sink(Arc::new(move |e| sink.lock().unwrap().push(e)));
    g.run(r.path(), Some("r1"), &["rev-parse", "HEAD"], false)
        .unwrap();
    g.run(r.path(), None, &["status", "--short"], false)
        .unwrap();
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[0].repo_id.as_deref(), Some("r1"));
    assert_eq!(seen[0].args, vec!["rev-parse", "HEAD"]);
    assert_eq!(seen[0].exit_code, Some(0));
    assert_eq!(seen[0].stdout.trim(), r.head());
    assert!(seen[1].id > seen[0].id);
    assert!(seen[0].started_at > 1_600_000_000_000);
}

#[test]
fn non_zero_exit_is_a_command_error_and_output_is_truncated_in_the_entry() {
    let r = TestRepo::new();
    let seen: Arc<Mutex<Vec<ConsoleEntry>>> = Arc::default();
    let sink = seen.clone();
    let g = Git::new(None).with_sink(Arc::new(move |e| sink.lock().unwrap().push(e)));
    let err = g
        .run(r.path(), None, &["rev-parse", "--verify", "nope"], false)
        .unwrap_err();
    match &err {
        GitError::Command { args, code, stderr } => {
            assert_eq!(args, &["rev-parse", "--verify", "nope"]);
            assert_eq!(*code, 128);
            assert!(!stderr.is_empty());
        }
        other => panic!("unexpected {other:?}"),
    }
    let api: ApiError = err.into();
    assert!(api.message.contains("fatal") || api.message.contains("Needed"));
    assert!(api.detail.is_some());
    assert_eq!(seen.lock().unwrap()[0].exit_code, Some(128));

    // 100 KB of stdout is cut to ~8 KiB in the console entry.
    let big: String = "x".repeat(100_000);
    let out = g
        .run_stdin(
            r.path(),
            None,
            &["hash-object", "--stdin", "-w"],
            true,
            big.as_bytes(),
        )
        .unwrap();
    assert_eq!(out.stdout.trim().len(), 40);
    let out = g
        .run(
            r.path(),
            None,
            &["cat-file", "blob", out.stdout.trim()],
            false,
        )
        .unwrap();
    assert_eq!(out.stdout.len(), 100_000);
    let last = seen.lock().unwrap().last().cloned().unwrap();
    assert!(last.stdout.len() < 8 * 1024 + 32);
    assert!(last.stdout.ends_with("[truncated]"));
}

#[test]
fn outside_a_repo_is_not_a_repo_error() {
    let dir = tempfile::tempdir().unwrap();
    let g = Git::new(None);
    let err = g.run(dir.path(), None, &["status"], false).unwrap_err();
    assert!(matches!(err, GitError::NotARepo(_)), "{err:?}");
}

#[test]
fn missing_git_binary_is_an_io_error() {
    let dir = tempfile::tempdir().unwrap();
    let g = Git::new(Some("/definitely/not/git".into()));
    assert!(matches!(
        g.run(dir.path(), None, &["status"], false),
        Err(GitError::Io(_))
    ));
}

#[test]
fn accepted_exit_codes_and_stdin() {
    let r = TestRepo::new();
    let g = Git::new(None);
    r.write("x.txt", "hi\n");
    let out = g
        .run_ok(
            r.path(),
            None,
            &["diff", "--no-index", "--", "/dev/null", "x.txt"],
            false,
            None,
            &[1],
        )
        .unwrap();
    assert_eq!(out.code, 1);
    assert!(out.stdout.contains("+hi"));
    assert!(g
        .run(
            r.path(),
            None,
            &["diff", "--no-index", "--", "/dev/null", "x.txt"],
            false
        )
        .is_err());
}

#[test]
fn only_silent_network_commands_are_marked_background() {
    use gitcore::{ops, AuthMode};
    let up = TestRepo::new();
    up.commit_file("a", "1", "one");
    let r = TestRepo::new();
    r.commit_file("b", "1", "two");
    r.sh(&["remote", "add", "origin", &up.path().to_string_lossy()]);
    let seen: Arc<Mutex<Vec<ConsoleEntry>>> = Arc::default();
    let sink = seen.clone();
    let g = Git::new(None).with_sink(Arc::new(move |e| sink.lock().unwrap().push(e)));
    let silent = g.clone().with_auth_mode(AuthMode::Silent);

    ops::fetch(&silent, &r.info, Some("origin"), false).unwrap();
    // a read run through the silent handle is not a background command: only network calls are
    silent
        .run(r.path(), None, &["status", "--short"], false)
        .unwrap();
    // the same fetch started by the user
    ops::fetch(&g, &r.info, Some("origin"), false).unwrap();

    let seen = seen.lock().unwrap();
    let flags: Vec<(&str, bool)> = seen
        .iter()
        .map(|e| {
            (
                e.args
                    .iter()
                    .find(|a| !a.starts_with('-'))
                    .unwrap()
                    .as_str(),
                e.background,
            )
        })
        .collect();
    assert_eq!(
        flags,
        vec![("fetch", true), ("status", false), ("fetch", false)]
    );
    // the flag reaches the frontend under its camelCase name
    let json = serde_json::to_value(&seen[0]).unwrap();
    assert_eq!(json["background"], serde_json::json!(true));
}

#[test]
fn run_raw_capped_gives_up_past_the_cap_and_keeps_small_output() {
    let r = TestRepo::new();
    r.commit_file("a.txt", &"x".repeat(100_000), "big");
    let g = git();
    let show = ["show", "HEAD:a.txt"];
    // Past the cap: git is stopped and no output is kept.
    assert!(g
        .run_raw_capped(r.path(), None, &show, false, &[], 10_000)
        .unwrap()
        .is_none());
    // Under the cap: same bytes as `run_raw`.
    let out = g
        .run_raw_capped(r.path(), None, &show, false, &[], 1_000_000)
        .unwrap()
        .unwrap();
    assert_eq!(out.stdout.len(), 100_000);
    assert!(!out.truncated);
    // A real failure is still an error.
    let nope = ["show", "HEAD:nope"];
    assert!(g
        .run_raw_capped(r.path(), None, &nope, false, &[], 1_000_000)
        .is_err());
}

#[test]
fn run_raw_capped_never_returns_cut_output_as_complete() {
    // Output just above the cap and small enough to sit in the pipe: git exits at once, possibly
    // before the reader notices that it crossed the cap. Many threads make the race likely.
    let r = TestRepo::new();
    let size = 60_000;
    r.commit_file("a.txt", &"x".repeat(size), "big");
    let g = git();
    std::thread::scope(|s| {
        for t in 0..16 {
            let (g, path) = (&g, r.path());
            s.spawn(move || {
                for i in 0..150 {
                    let cap = size - 1 - ((i + t) % 8) * 500;
                    let out = g
                        .run_raw_capped(path, None, &["show", "HEAD:a.txt"], false, &[], cap)
                        .unwrap();
                    assert!(
                        out.is_none(),
                        "run {i}: cap {cap} gave {} bytes",
                        out.map_or(0, |o| o.stdout.len())
                    );
                }
            });
        }
    });
}
