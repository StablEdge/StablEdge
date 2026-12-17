//! `ensure_repo` 与只读 `git_status` 的用例：写链不再门控（方案 C 支10a），两版都跑。

use std::path::Path;

use super::*;
use tempfile::tempdir;

fn git_available() -> bool {
    let mut cmd = std::process::Command::new("git");
    cmd.arg("--version");
    crate::process::no_window::apply_std(&mut cmd);
    cmd.output().map(|o| o.status.success()).unwrap_or(false)
}

fn run_git(root: &Path, args: &[&str]) -> std::process::Output {
    let mut command = std::process::Command::new("git");
    command.current_dir(root).args(args);
    crate::process::no_window::apply_std(&mut command);
    command.output().expect("run git")
}

#[tokio::test]
async fn ensure_repo_inits_then_idempotent() {
    if !git_available() {
        return;
    }
    let dir = tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let allowed = vec![root.clone()];

    let identity = GitIdentityInput {
        name: "Tester".to_string(),
        email: "tester@example.invalid".to_string(),
        scope: GitIdentityScope::Local,
    };
    let first = ensure_repo(&root, &allowed, Some(&identity))
        .await
        .expect("init ok");
    assert!(first.initialized);
    assert!(dir.path().join(".git").exists());

    let second = ensure_repo(&root, &allowed, None)
        .await
        .expect("idempotent ok");
    assert!(!second.initialized);
}

#[tokio::test]
async fn ensure_repo_never_reinitializes_unreadable_existing_git_directory() {
    if !git_available() {
        return;
    }
    let dir = tempdir().unwrap();
    let marker = dir.path().join(".git");
    std::fs::create_dir(&marker).unwrap();
    std::fs::write(marker.join("owner-sentinel"), "preserve").unwrap();

    let error = ensure_repo(dir.path(), &[dir.path().to_path_buf()], None)
        .await
        .expect_err("existing unresolved .git must fail closed");

    assert_eq!(error.code, codes::EXISTING_REPO_UNREADABLE);
    assert_eq!(
        std::fs::read_to_string(marker.join("owner-sentinel")).unwrap(),
        "preserve"
    );
    assert!(!marker.join("HEAD").exists());
    assert!(!marker.join("config").exists());
}

#[tokio::test]
async fn ensure_repo_leaves_subfolders_of_another_repo_alone() {
    if !git_available() {
        return;
    }
    let dir = tempdir().unwrap();
    assert!(run_git(dir.path(), &["init"]).status.success());
    let child = dir.path().join("existing-project");
    std::fs::create_dir(&child).unwrap();

    let response = ensure_repo(&child, std::slice::from_ref(&child), None)
        .await
        .expect("subfolder of a repo is left untouched");
    assert!(!response.initialized);
    assert!(!child.join(".git").exists());
}

#[tokio::test]
async fn ensure_repo_preserves_existing_history_and_local_identity() {
    if !git_available() {
        return;
    }
    let dir = tempdir().unwrap();
    assert!(run_git(dir.path(), &["init"]).status.success());
    assert!(
        run_git(dir.path(), &["config", "user.name", "Existing Owner"])
            .status
            .success()
    );
    assert!(run_git(
        dir.path(),
        &["config", "user.email", "owner@example.invalid"]
    )
    .status
    .success());
    std::fs::write(dir.path().join("tracked.txt"), "history").unwrap();
    assert!(run_git(dir.path(), &["add", "tracked.txt"])
        .status
        .success());
    assert!(run_git(dir.path(), &["commit", "-m", "existing history"])
        .status
        .success());
    let before_head = run_git(dir.path(), &["rev-parse", "HEAD"]).stdout;
    let before_config = std::fs::read(dir.path().join(".git/config")).unwrap();

    let response = ensure_repo(dir.path(), &[dir.path().to_path_buf()], None)
        .await
        .expect("existing repository");

    assert!(!response.initialized);
    assert_eq!(
        run_git(dir.path(), &["rev-parse", "HEAD"]).stdout,
        before_head
    );
    assert_eq!(
        std::fs::read(dir.path().join(".git/config")).unwrap(),
        before_config
    );
}

#[tokio::test]
async fn ensure_repo_rejects_outside_allowed() {
    let dir = tempdir().unwrap();
    let other = tempdir().unwrap();
    let err = ensure_repo(dir.path(), &[other.path().to_path_buf()], None)
        .await
        .expect_err("越权根必须拒绝");
    assert_eq!(err.code, crate::git_status::codes::PATH_NOT_ALLOWED);
}

/// 不再自动建库后，非仓库项目是常态：状态与行号槽基线都要安静降级、不报错，
/// 也不能顺手建出 `.git`。
#[tokio::test]
async fn plain_project_status_and_baseline_degrade_quietly() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("notes.txt");
    std::fs::write(&file, "plain").unwrap();
    let allowed = vec![dir.path().to_path_buf()];

    let status = crate::git_status::load_git_status(dir.path(), &allowed)
        .await
        .expect("plain status is not an error");
    assert!(!status.is_repo);
    assert!(status.changes.is_empty());
    let baseline = crate::git_status::load_git_baseline(&file, &allowed)
        .await
        .expect("plain baseline is not an error");
    assert!(!baseline.found);
    assert!(!dir.path().join(".git").exists());
}

#[tokio::test]
async fn status_stays_inside_nested_member_repo() {
    if !git_available() {
        return;
    }
    let dir = tempdir().unwrap();
    let outer = dir.path();
    assert!(run_git(outer, &["init"]).status.success());
    assert!(run_git(outer, &["config", "user.name", "Outer"])
        .status
        .success());
    assert!(
        run_git(outer, &["config", "user.email", "outer@example.invalid"])
            .status
            .success()
    );
    std::fs::write(outer.join("outer.txt"), "outer-base").unwrap();
    assert!(run_git(outer, &["add", "outer.txt"]).status.success());
    assert!(run_git(outer, &["commit", "-m", "outer"]).status.success());

    let member = outer.join("member");
    std::fs::create_dir(&member).unwrap();
    assert!(run_git(&member, &["init"]).status.success());
    assert!(run_git(&member, &["config", "user.name", "Inner"])
        .status
        .success());
    assert!(
        run_git(&member, &["config", "user.email", "inner@example.invalid"])
            .status
            .success()
    );
    std::fs::write(member.join("inner.txt"), "inner-base").unwrap();
    assert!(run_git(&member, &["add", "inner.txt"]).status.success());
    assert!(run_git(&member, &["commit", "-m", "inner"])
        .status
        .success());

    std::fs::write(outer.join("outer.txt"), "outer-changed").unwrap();
    std::fs::write(member.join("inner.txt"), "inner-changed").unwrap();

    let allowed = vec![outer.to_path_buf(), member.clone()];
    let member_status = crate::git_status::load_git_status(&member, &allowed)
        .await
        .expect("member status");
    assert!(member_status.is_repo);
    assert!(member_status
        .changes
        .iter()
        .any(|change| change.path.replace('\\', "/").ends_with("inner.txt")));
    assert!(member_status
        .changes
        .iter()
        .all(|change| { !change.path.replace('\\', "/").ends_with("outer.txt") }));

    let child_without_git = outer.join("plain");
    std::fs::create_dir(&child_without_git).unwrap();
    let nested_status =
        crate::git_status::load_git_status(&child_without_git, &[outer.to_path_buf()])
            .await
            .expect("plain child status");
    assert!(!nested_status.is_repo);
}

#[tokio::test]
async fn two_members_status_and_baseline_stay_isolated() {
    if !git_available() {
        return;
    }
    let dir = tempdir().unwrap();
    let member_a = dir.path().join("frontend");
    let member_b = dir.path().join("backend");
    std::fs::create_dir(&member_a).unwrap();
    std::fs::create_dir(&member_b).unwrap();
    for (root, name) in [(&member_a, "A"), (&member_b, "B")] {
        assert!(run_git(root, &["init"]).status.success());
        assert!(run_git(root, &["config", "user.name", name])
            .status
            .success());
        assert!(run_git(
            root,
            &["config", "user.email", &format!("{name}@example.invalid")]
        )
        .status
        .success());
        std::fs::write(root.join("app.txt"), format!("{name}-base")).unwrap();
        assert!(run_git(root, &["add", "app.txt"]).status.success());
        assert!(run_git(root, &["commit", "-m", name]).status.success());
    }
    std::fs::write(member_a.join("app.txt"), "A-changed").unwrap();
    std::fs::write(member_b.join("app.txt"), "B-changed").unwrap();

    let allowed = vec![member_a.clone(), member_b.clone()];
    let status_a = crate::git_status::load_git_status(&member_a, &allowed)
        .await
        .expect("member a status");
    let status_b = crate::git_status::load_git_status(&member_b, &allowed)
        .await
        .expect("member b status");
    assert!(status_a.changes.iter().any(|change| {
        change.path.replace('\\', "/").ends_with("frontend/app.txt")
            || change.path.replace('\\', "/").ends_with("app.txt")
    }));
    assert!(status_a
        .changes
        .iter()
        .all(|change| { !change.path.replace('\\', "/").contains("backend") }));
    assert!(status_b.changes.iter().any(|change| {
        change.path.replace('\\', "/").contains("backend")
            || change.path.replace('\\', "/").ends_with("app.txt")
    }));
    assert!(status_b
        .changes
        .iter()
        .all(|change| { !change.path.replace('\\', "/").contains("frontend") }));

    let second_only =
        crate::git_status::load_git_status(&member_b, std::slice::from_ref(&member_b))
            .await
            .expect("non-first member allowlist");
    assert!(second_only.is_repo);

    let baseline = crate::git_status::load_git_baseline(&member_a.join("app.txt"), &allowed)
        .await
        .expect("member a baseline");
    assert!(baseline.found);
    assert_eq!(baseline.content, "A-base");
}
