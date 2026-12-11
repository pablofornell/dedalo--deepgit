mod common;

use common::*;
use gitcore::tree::{rev_grep, rev_grep_with_limit, rev_grep_with_limits, rev_tree};
use gitcore::{GitError, GrepQuery, GrepResult, LocalOnlyKind, TreeEntryKind, TreeLocalState};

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

// ---- rev_grep

fn query(pattern: &str) -> GrepQuery {
    GrepQuery {
        pattern: pattern.into(),
        case_sensitive: true,
        ..GrepQuery::default()
    }
}

fn globs(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| s.to_string()).collect()
}

/// `path:line` of every hit, in result order.
fn hits(r: &GrepResult) -> Vec<String> {
    r.files
        .iter()
        .flat_map(|f| {
            f.lines
                .iter()
                .map(move |l| format!("{}:{}", f.path, l.line))
        })
        .collect()
}

fn grep_repo() -> TestRepo {
    let repo = TestRepo::new();
    repo.commit_file(
        "src/main.ts",
        "const Foo = 1;\nlet foobar = 2;\nfoo();\n",
        "a",
    );
    repo.commit_file("src/deep/util.ts", "export const foo = 3;\n", "b");
    repo.commit_file("src/style.css", "a { foo: bar }\n", "c");
    repo.commit_file("docs/readme.md", "# Foo\nnothing here\n", "d");
    repo.commit_file("top.ts", "foo at the root\r\n", "e");
    repo.sh(&["branch", "snap"]);
    // not in the revision: the search reads the commit, not the disk
    repo.commit_file("later.ts", "foo later\n", "later");
    repo.write("src/main.ts", "foo on the disk only\n");
    repo
}

#[test]
fn searches_a_literal_in_the_commit_and_groups_by_file() {
    let repo = grep_repo();
    let r = rev_grep(&git(), &repo.info, "snap", &query("foo")).expect("grep");
    assert!(!r.truncated);
    assert_eq!(
        hits(&r),
        [
            "src/deep/util.ts:1",
            "src/main.ts:2",
            "src/main.ts:3",
            "src/style.css:1",
            "top.ts:1",
        ]
    );
    let main = r
        .files
        .iter()
        .find(|f| f.path == "src/main.ts")
        .expect("main");
    assert_eq!(main.lines[0].text, "let foobar = 2;");
    // the line end is not part of the text
    let top = r.files.iter().find(|f| f.path == "top.ts").expect("top");
    assert_eq!(top.lines[0].text, "foo at the root");
}

#[test]
fn the_literal_is_not_a_regex_and_may_start_with_a_dash() {
    let repo = TestRepo::new();
    repo.commit_file("a.txt", "x.y\nxzy\n-v flag\n(open\n", "a");
    let lit = |p: &str| hits(&rev_grep(&git(), &repo.info, "HEAD", &query(p)).expect("grep"));
    assert_eq!(lit("x.y"), ["a.txt:1"]);
    assert_eq!(lit("-v"), ["a.txt:3"]);
    assert_eq!(lit("(open"), ["a.txt:4"]);
}

#[test]
fn case_sensitivity() {
    let repo = grep_repo();
    let mut q = query("foo");
    q.case_sensitive = false;
    let r = rev_grep(&git(), &repo.info, "snap", &q).expect("grep");
    let h = hits(&r);
    assert!(h.contains(&"docs/readme.md:1".to_string()), "{h:?}");
    assert!(h.contains(&"src/main.ts:1".to_string()), "{h:?}");
    assert_eq!(h.len(), 7);
}

#[test]
fn whole_word() {
    let repo = grep_repo();
    let mut q = query("foo");
    q.whole_word = true;
    let r = rev_grep(&git(), &repo.info, "snap", &q).expect("grep");
    // "foobar" is not a hit
    assert_eq!(
        hits(&r),
        [
            "src/deep/util.ts:1",
            "src/main.ts:3",
            "src/style.css:1",
            "top.ts:1",
        ]
    );
}

#[test]
fn regular_expression() {
    let repo = grep_repo();
    let mut q = query("^(let|const) \\w+ =");
    q.regex = true;
    let r = rev_grep(&git(), &repo.info, "snap", &q).expect("grep");
    assert_eq!(hits(&r), ["src/main.ts:1", "src/main.ts:2"]);
}

#[test]
fn an_invalid_regular_expression_is_a_clear_error() {
    let repo = grep_repo();
    let mut q = query("(unclosed");
    q.regex = true;
    match rev_grep(&git(), &repo.info, "snap", &q) {
        Err(GitError::Invalid(m)) => assert!(m.starts_with("Invalid regular expression"), "{m}"),
        other => panic!("expected Invalid, got {other:?}"),
    }
}

#[test]
fn include_and_exclude_globs() {
    let repo = grep_repo();
    let run = |include: &[&str], exclude: &[&str]| {
        let mut q = query("foo");
        q.include = globs(include);
        q.exclude = globs(exclude);
        let r = rev_grep(&git(), &repo.info, "snap", &q).expect("grep");
        r.files.into_iter().map(|f| f.path).collect::<Vec<_>>()
    };
    // a bare pattern matches in any folder, the root included
    assert_eq!(
        run(&["*.ts"], &[]),
        ["src/deep/util.ts", "src/main.ts", "top.ts"]
    );
    assert_eq!(
        run(&["src/**"], &[]),
        ["src/deep/util.ts", "src/main.ts", "src/style.css"]
    );
    // a folder name holds what is inside it
    assert_eq!(run(&["deep"], &[]), ["src/deep/util.ts"]);
    assert_eq!(
        run(&["src"], &["*.css"]),
        ["src/deep/util.ts", "src/main.ts"]
    );
    assert_eq!(run(&["*.{css,md}"], &[]), ["src/style.css"]);
    assert_eq!(run(&[], &["src/**"]), ["top.ts"]);
    assert_eq!(run(&["*.ts"], &["src/deep"]), ["src/main.ts", "top.ts"]);
    // blank entries are ignored
    assert_eq!(run(&["  "], &["src", ""]), ["top.ts"]);
}

#[test]
fn no_match_and_empty_pattern_give_an_empty_result() {
    let repo = grep_repo();
    let r = rev_grep(&git(), &repo.info, "snap", &query("zzz-not-there")).expect("grep");
    assert!(r.files.is_empty() && !r.truncated);
    let r = rev_grep(&git(), &repo.info, "snap", &query("")).expect("grep");
    assert!(r.files.is_empty() && !r.truncated);
}

#[test]
fn binary_files_are_skipped() {
    let repo = TestRepo::new();
    repo.commit_file("text.txt", "needle\n", "t");
    repo.commit_file("bin.dat", "needle\0\u{1}\u{2}\n", "b");
    let r = rev_grep(&git(), &repo.info, "HEAD", &query("needle")).expect("grep");
    assert_eq!(hits(&r), ["text.txt:1"]);
}

#[test]
fn long_lines_are_cut_on_a_character_boundary() {
    let repo = TestRepo::new();
    let line = format!("needle {}", "\u{e9}".repeat(1500));
    repo.commit_file("long.txt", &format!("{line}\n"), "l");
    let r = rev_grep(&git(), &repo.info, "HEAD", &query("needle")).expect("grep");
    let text = &r.files[0].lines[0].text;
    assert_eq!(text.chars().count(), 1000);
    assert!(text.starts_with("needle \u{e9}"));
}

#[test]
fn stops_at_the_limit_and_says_so() {
    let repo = TestRepo::new();
    repo.commit_file("a.txt", "hit 1\nhit 2\nhit 3\n", "a");
    repo.commit_file("b.txt", "hit 4\nhit 5\n", "b");
    let g = git();
    let r = rev_grep_with_limit(&g, &repo.info, "HEAD", &query("hit"), 4).expect("grep");
    assert!(r.truncated);
    assert_eq!(hits(&r), ["a.txt:1", "a.txt:2", "a.txt:3", "b.txt:1"]);
    // exactly the limit is not truncated
    let r = rev_grep_with_limit(&g, &repo.info, "HEAD", &query("hit"), 5).expect("grep");
    assert!(!r.truncated);
    assert_eq!(hits(&r).len(), 5);
}

#[test]
fn grep_refuses_a_bad_revision() {
    let repo = grep_repo();
    match rev_grep(&git(), &repo.info, "origin/nope", &query("foo")) {
        Err(GitError::Invalid(m)) => assert!(m.contains("origin/nope"), "{m}"),
        other => panic!("expected Invalid, got {other:?}"),
    }
    assert!(matches!(
        rev_grep(&git(), &repo.info, "--all", &query("foo")),
        Err(GitError::Invalid(_))
    ));
}

// ---- rev_grep: locale, NUL inside a line, PCRE fallback, brace cap, time limit

/// Whether this system has the UTF-8 locale the search asks for.
#[cfg(unix)]
fn has_utf8_locale() -> bool {
    std::process::Command::new("locale")
        .arg("-a")
        .output()
        .map(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .any(|l| l.eq_ignore_ascii_case("C.UTF-8") || l.eq_ignore_ascii_case("C.utf8"))
        })
        .unwrap_or(false)
}

#[cfg(unix)]
#[test]
fn case_insensitive_search_folds_non_ascii_letters() {
    if !has_utf8_locale() {
        eprintln!("skipped: no C.UTF-8 locale on this system");
        return;
    }
    let repo = TestRepo::new();
    repo.commit_file("u.txt", "El \u{d1}and\u{fa} corre\nfoo\n", "u");
    let mut q = query("\u{f1}and\u{fa}");
    q.case_sensitive = false;
    let r = rev_grep(&git(), &repo.info, "HEAD", &q).expect("grep");
    assert_eq!(hits(&r), ["u.txt:1"]);
    // the same with a regex and with whole word
    q.regex = true;
    q.whole_word = true;
    q.pattern = "\u{f1}.nd\u{fa}".into();
    let r = rev_grep(&git(), &repo.info, "HEAD", &q).expect("grep");
    assert_eq!(hits(&r), ["u.txt:1"]);
    // case sensitive: no hit
    q.case_sensitive = true;
    q.pattern = "\u{f1}and\u{fa}".into();
    q.regex = false;
    let r = rev_grep(&git(), &repo.info, "HEAD", &q).expect("grep");
    assert!(r.files.is_empty());
}

#[test]
fn a_nul_past_the_binary_check_does_not_split_the_line() {
    let repo = TestRepo::new();
    // `-I` only looks at the first 8000 bytes: this one is "text" for git
    let mut body = "filler line\n".repeat(1000);
    body.push_str("needle\0tail\nneedle two\n");
    repo.commit_file("a/late.txt", &body, "late");
    repo.commit_file("z/next.txt", "needle after\n", "next");
    let r = rev_grep(&git(), &repo.info, "HEAD", &query("needle")).expect("grep");
    let paths: Vec<&str> = r.files.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(paths, ["a/late.txt", "z/next.txt"]);
    let late = &r.files[0].lines;
    assert_eq!(
        (late[0].line, late[0].text.as_str()),
        (1001, "needle\u{fffd}tail")
    );
    assert_eq!((late[1].line, late[1].text.as_str()), (1002, "needle two"));
    assert_eq!(r.files[1].lines[0].text, "needle after");
}

#[test]
fn too_many_brace_alternatives_are_refused() {
    let repo = grep_repo();
    let mut q = query("foo");
    q.include = globs(&["{a,b}".repeat(30).as_str()]);
    match rev_grep(&git(), &repo.info, "snap", &q) {
        Err(GitError::Invalid(m)) => assert!(m.contains("Too many"), "{m}"),
        other => panic!("expected Invalid, got {other:?}"),
    }
}

/// A `git` that runs `body` first (a shell snippet that may `exit` or `exec`), then the real git.
#[cfg(unix)]
fn git_with_wrapper(dir: &std::path::Path, body: &str) -> gitcore::Git {
    use std::os::unix::fs::PermissionsExt;
    let bin = dir.join("git-wrapper");
    std::fs::write(&bin, format!("#!/bin/sh\n{body}\nexec git \"$@\"\n")).expect("write");
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).expect("chmod");
    gitcore::Git::new(Some(bin))
}

#[cfg(unix)]
#[test]
fn a_regex_falls_back_to_posix_when_git_has_no_pcre() {
    let repo = grep_repo();
    let tmp = tempfile::tempdir().expect("tmp");
    // like a git built without PCRE: `-P` is refused with exit 128
    let g = git_with_wrapper(
        tmp.path(),
        r#"for a in "$@"; do
  if [ "$a" = "-P" ]; then
    echo "fatal: cannot use Perl-compatible regexes when not compiled with USE_LIBPCRE" >&2
    exit 128
  fi
done"#,
    );
    let mut q = query("^(let|const) [A-Za-z]+ =");
    q.regex = true;
    let r = rev_grep(&g, &repo.info, "snap", &q).expect("grep");
    assert_eq!(hits(&r), ["src/main.ts:1", "src/main.ts:2"]);
    // a real regex error is still an error with the fallback
    q.pattern = "(unclosed".into();
    assert!(matches!(
        rev_grep(&g, &repo.info, "snap", &q),
        Err(GitError::Invalid(m)) if m.starts_with("Invalid regular expression")
    ));
}

#[cfg(unix)]
#[test]
fn a_search_past_the_time_limit_is_killed_and_reported_as_truncated() {
    let repo = grep_repo();
    let tmp = tempfile::tempdir().expect("tmp");
    // `grep` never ends (`exec`: the process the runner kills is the sleeping one)
    let g = git_with_wrapper(
        tmp.path(),
        r#"case " $* " in *" grep "*) exec sleep 60;; esac"#,
    );
    let started = std::time::Instant::now();
    let r = rev_grep_with_limits(
        &g,
        &repo.info,
        "snap",
        &query("foo"),
        5000,
        std::time::Duration::from_millis(300),
    )
    .expect("grep");
    assert!(r.truncated);
    assert!(r.files.is_empty());
    assert!(started.elapsed().as_secs() < 20, "{:?}", started.elapsed());
}
