mod common;

use common::*;
use gitcore::discover;

#[test]
fn finds_nested_repos_and_skips_ignored_dirs() {
    let root = tempfile::tempdir().unwrap();
    let r = root.path();
    init_at(r);
    for sub in [
        "apps/web",
        "libs/core",
        "node_modules/pkg",
        "target/x",
        ".hidden/y",
    ] {
        std::fs::create_dir_all(r.join(sub)).unwrap();
        init_at(&r.join(sub));
    }
    // A `.git` file (worktree/submodule style) also marks a repo.
    std::fs::create_dir_all(r.join("sub/mod")).unwrap();
    std::fs::write(r.join("sub/mod/.git"), "gitdir: ../../.git/modules/mod\n").unwrap();
    // Too deep.
    std::fs::create_dir_all(r.join("a/b/c/d/e")).unwrap();
    init_at(&r.join("a/b/c/d/e"));

    let found = discover::find_repos(r, 4);
    let rels: Vec<String> = found
        .iter()
        .map(|p| slashed(&p.strip_prefix(r).unwrap().to_string_lossy()))
        .collect();
    assert_eq!(rels, vec!["", "apps/web", "libs/core", "sub/mod"]);
}

#[test]
fn make_project_assigns_names_and_ids() {
    let root = tempfile::tempdir().unwrap();
    let r = root.path();
    init_at(r);
    for i in 0..9 {
        let sub = r.join(format!("pkg{i}"));
        std::fs::create_dir_all(&sub).unwrap();
        init_at(&sub);
    }
    let project = discover::make_project(r);
    assert_eq!(project.repos.len(), 10);
    let root_name = gitcore::paths::canonicalize(r)
        .unwrap()
        .file_name()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    assert_eq!(project.repos[0].name, root_name);
    assert_eq!(project.repos[1].name, "pkg0");
    assert_eq!(project.repos[9].name, "pkg8");
    assert_eq!(project.repos[0].id.len(), 12);
    assert!(project.repos[0].id.chars().all(|c| c.is_ascii_hexdigit()));
    // Ids are stable and unique.
    let again = discover::make_project(r);
    assert_eq!(project.repos[3].id, again.repos[3].id);
    let mut ids: Vec<&String> = project.repos.iter().map(|r| &r.id).collect();
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), 10);
}

#[test]
fn non_repo_root_without_children_is_empty() {
    let root = tempfile::tempdir().unwrap();
    assert!(discover::find_repos(root.path(), 4).is_empty());
    assert!(discover::make_project(root.path()).repos.is_empty());
}

#[test]
fn not_found_reason_agrees_with_what_a_scan_finds() {
    let root = tempfile::tempdir().unwrap();
    let r = root.path();
    let cases = [
        "apps/web",
        "a/b/c/d",
        "a/b/c/d/e",
        "node_modules/pkg",
        "target/x",
        "dist/x",
        "build/x",
        ".venv/x",
        ".hidden/y",
        "ok/.dotrepo",
        "ok/node_modules/deep",
        "deep/er/est/x",
    ];
    for sub in cases {
        std::fs::create_dir_all(r.join(sub)).unwrap();
        init_at(&r.join(sub));
    }
    let found = discover::find_repos(r, discover::MAX_DEPTH);
    for sub in cases {
        let path = r.join(sub);
        let reason = discover::not_found_reason(r, &path);
        assert_eq!(
            reason.is_none(),
            found.contains(&path),
            "{sub}: reason {reason:?}"
        );
    }
    let reason = |sub: &str| discover::not_found_reason(r, &r.join(sub)).unwrap();
    assert!(reason("a/b/c/d/e").contains("4 levels deep"));
    assert!(reason("a/b/c/d/e").contains("5 levels below"));
    assert!(reason("node_modules/pkg").contains("\"node_modules\""));
    assert!(reason("ok/.dotrepo").contains("\".dotrepo\""));
    // the project folder itself, and paths outside it, are not a problem of the scan
    assert_eq!(discover::not_found_reason(r, r), None);
    assert_eq!(
        discover::not_found_reason(r, std::path::Path::new("/elsewhere/x")),
        None
    );
}

#[test]
fn a_scan_follows_a_removed_or_restored_git_folder() {
    let root = tempfile::tempdir().unwrap();
    let r = root.path();
    init_at(r);
    std::fs::create_dir_all(r.join("api")).unwrap();
    init_at(&r.join("api"));
    let rels = |found: Vec<std::path::PathBuf>| -> Vec<String> {
        found
            .iter()
            .map(|p| slashed(&p.strip_prefix(r).unwrap().to_string_lossy()))
            .collect()
    };
    assert_eq!(rels(discover::find_repos(r, 4)), vec!["", "api"]);

    // the root loses its `.git`: the nested repo stays, the root is not a repo any more
    std::fs::remove_dir_all(r.join(".git")).unwrap();
    assert_eq!(rels(discover::find_repos(r, 4)), vec!["api"]);
    assert!(!discover::is_repo(r));

    // the last repo goes too: the folder holds no repository, and make_project says so
    std::fs::remove_dir_all(r.join("api").join(".git")).unwrap();
    assert!(discover::find_repos(r, 4).is_empty());
    assert!(discover::make_project(r).repos.is_empty());

    // `git init` again: the same folder is found, with the same id as before
    let before = discover::repo_id(r);
    init_at(r);
    let project = discover::make_project(r);
    assert_eq!(project.repos.len(), 1);
    assert_eq!(project.repos[0].id, before);
}

#[test]
fn only_a_readable_folder_that_holds_something_without_a_git_entry_is_definitely_not_a_repo() {
    let root = tempfile::tempdir().unwrap();
    let r = root.path();

    // a working folder whose `.git` is gone: definitely not a repo
    let plain = r.join("plain");
    std::fs::create_dir_all(&plain).unwrap();
    std::fs::write(plain.join("notes.txt"), "x").unwrap();
    assert!(discover::is_definitely_not_repo(&plain));

    // a repo (a `.git` folder, or a `.git` file) is not
    let repo = r.join("repo");
    std::fs::create_dir_all(&repo).unwrap();
    init_at(&repo);
    assert!(!discover::is_definitely_not_repo(&repo));
    let wt = r.join("wt");
    std::fs::create_dir_all(&wt).unwrap();
    std::fs::write(wt.join(".git"), "gitdir: ../repo/.git/worktrees/wt\n").unwrap();
    assert!(!discover::is_definitely_not_repo(&wt));

    // missing and empty folders (an unmounted mount point) are unknown, not "not a repo"
    assert!(!discover::is_definitely_not_repo(&r.join("missing")));
    let empty = r.join("empty");
    std::fs::create_dir_all(&empty).unwrap();
    assert!(!discover::is_definitely_not_repo(&empty));
    // a file is not a folder
    assert!(!discover::is_definitely_not_repo(&plain.join("notes.txt")));
}

#[cfg(unix)]
#[test]
fn an_unreadable_folder_is_not_definitely_anything() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    let locked = root.path().join("locked");
    std::fs::create_dir_all(&locked).unwrap();
    std::fs::write(locked.join("notes.txt"), "x").unwrap();
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
    let unreadable = std::fs::read_dir(&locked).is_err(); // root can still read it
    let answer = discover::is_definitely_not_repo(&locked);
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
    if unreadable {
        assert!(!answer);
    }
}

#[test]
fn a_deleted_folder_is_definitely_gone_only_below_a_readable_non_empty_parent() {
    let root = tempfile::tempdir().unwrap();
    let r = root.path();

    // a repo folder deleted from a project that still holds other files: gone
    std::fs::write(r.join("README.md"), "x").unwrap();
    assert!(discover::is_definitely_gone(&r.join("api")));

    // a folder that exists is not gone
    std::fs::create_dir_all(r.join("web")).unwrap();
    assert!(!discover::is_definitely_gone(&r.join("web")));

    // below an empty parent (an unmounted mount point) or a missing parent: unknown, not gone
    let mount = r.join("mnt");
    std::fs::create_dir_all(&mount).unwrap();
    assert!(!discover::is_definitely_gone(&mount.join("repo")));
    assert!(!discover::is_definitely_gone(&r.join("nowhere/repo")));
}
