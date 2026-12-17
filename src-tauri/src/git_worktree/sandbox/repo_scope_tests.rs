//! 0.4.4 子代理沙箱按仓库定位：执行根目录是多个仓库的父目录时的推断、校验、写范围，
//! 两个仓库各一条集成分支并行合并、分别应用，以及影子仓库先排除后计数。

use std::path::Path;
use std::time::Duration;

use tempfile::tempdir;

use super::pool::SandboxAcquired;
use super::repo_scope::{self, Intent, Resolved, CANDIDATES_MARKER};
use super::shadow_rules::{new_file_count, top_dirs};
use super::tests::{git_available, init_repo, overlay_dir};
use super::*;
use crate::storage::db::subagent_branch::INTEGRATION_NAME;

async fn non_git(dir: &Path) -> bool {
    super::super::ops::toplevel(dir).await.unwrap().is_none()
}

/// 父目录下按名字建 git 仓库，另建一个普通目录 `plain`。
fn parent_with(parent: &Path, repos: &[&str]) {
    for name in repos {
        let dir = parent.join(name);
        std::fs::create_dir_all(&dir).unwrap();
        init_repo(&dir);
    }
    std::fs::create_dir_all(parent.join("plain")).unwrap();
}

async fn resolve(u: &Path, exec: &Path, repo: Option<&str>) -> Result<Resolved, WorktreeError> {
    repo_scope::resolve(u, "t1", exec, repo, Intent::Create).await
}

async fn take(u: &Path, resolved: &Resolved, branch: &str) -> SandboxAcquired {
    match acquire_scoped(u, "t1", resolved, Some(branch), None, Duration::ZERO)
        .await
        .unwrap()
    {
        AcquireOutcome::Acquired(acquired) => acquired,
        AcquireOutcome::Queued(queued) => panic!("unexpected queue: {queued:?}"),
    }
}

#[tokio::test]
async fn parent_with_one_many_or_no_repos() {
    let (user_root, one, many, none) = (
        tempdir().unwrap(),
        tempdir().unwrap(),
        tempdir().unwrap(),
        tempdir().unwrap(),
    );
    if !git_available() || !non_git(one.path()).await {
        return;
    }
    let u = user_root.path();
    parent_with(one.path(), &["app"]);
    let got = resolve(u, one.path(), None).await.unwrap();
    assert!(repo_scope::same_dir(
        &got.origin_root,
        &one.path().join("app")
    ));
    assert!(got.scope_root.is_some());

    parent_with(many.path(), &["a", "b"]);
    let err = resolve(u, many.path(), None).await.unwrap_err();
    assert_eq!(err.code, repo_scope::ERROR_REPO_REQUIRED);
    let (_, json) = err.message.split_once(CANDIDATES_MARKER).unwrap();
    let candidates: Vec<String> = serde_json::from_str(json).unwrap();
    assert_eq!(candidates, ["a", "b"]);
    let picked = resolve(u, many.path(), Some("b")).await.unwrap();
    assert!(repo_scope::same_dir(
        &picked.origin_root,
        &many.path().join("b")
    ));

    std::fs::create_dir_all(none.path().join("src")).unwrap();
    let got = resolve(u, none.path(), None).await.unwrap();
    assert!(repo_scope::same_dir(&got.origin_root, none.path()));
    assert_eq!(got.scope_root, None);
}

#[tokio::test]
async fn repo_outside_missing_or_not_a_repo_is_invalid() {
    let (user_root, parent) = (tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(parent.path()).await {
        return;
    }
    let (u, p) = (user_root.path(), parent.path());
    parent_with(p, &["a"]);
    std::fs::create_dir_all(p.join("a/src")).unwrap();
    let outside = p.parent().unwrap().to_string_lossy().into_owned();
    for repo in ["../a", outside.as_str(), "missing", "plain", "a/src"] {
        let err = resolve(u, p, Some(repo)).await.unwrap_err();
        assert_eq!(err.code, repo_scope::ERROR_REPO_INVALID, "repo={repo}");
    }
}

#[tokio::test]
async fn two_repos_integrate_in_parallel_and_apply_separately() {
    let (user_root, parent) = (tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(parent.path()).await {
        return;
    }
    let (u, p) = (user_root.path(), parent.path());
    parent_with(p, &["a", "b"]);
    for (repo, name) in [("a", "fa"), ("b", "fb")] {
        let resolved = resolve(u, p, Some(repo)).await.unwrap();
        branch_create(u, "t1", &resolved.origin_root, name, None, false, None)
            .await
            .unwrap();
        let got = take(u, &resolved, name).await;
        assert!(repo_scope::same_dir(&got.origin_root, &p.join(repo)));
        std::fs::write(
            overlay_dir(&got.scope_id).join("app.txt"),
            format!("{repo}\n"),
        )
        .unwrap();
        release(u, &got.scope_id, true, "work").await.unwrap();
        branch_merge(u, "t1", None, name, "").await.unwrap();
    }
    let listed = branch_list(u, "t1").await.unwrap();
    let integrations: Vec<_> = listed
        .branches
        .iter()
        .filter(|b| b.name == INTEGRATION_NAME)
        .map(|b| b.repo_key.clone())
        .collect();
    assert_eq!(integrations.len(), 2);
    assert_ne!(integrations[0], integrations[1]);

    let ambiguous = apply(u, "t1", ApplyOptions::default()).await.unwrap_err();
    assert_eq!(ambiguous.code, repo_scope::ERROR_REPO_REQUIRED);
    let key_a = repo_scope::key_of(p, Some("a")).await.unwrap();
    let options = ApplyOptions {
        repo_key: key_a,
        ..Default::default()
    };
    assert!(matches!(
        apply(u, "t1", options).await.unwrap(),
        ApplyOutcome::Applied { .. }
    ));
    assert_eq!(
        std::fs::read_to_string(p.join("a/app.txt")).unwrap().trim(),
        "a"
    );
    assert_eq!(
        std::fs::read_to_string(p.join("b/app.txt")).unwrap().trim(),
        "base"
    );
    // 只剩 b 待应用：不传 repo 也能定位。
    assert!(matches!(
        apply(u, "t1", ApplyOptions::default()).await.unwrap(),
        ApplyOutcome::Applied { .. }
    ));
    assert_eq!(
        std::fs::read_to_string(p.join("b/app.txt")).unwrap().trim(),
        "b"
    );
}

/// 同一主仓库的两个检出（主仓 + `git worktree add`）共用一个池键：集成分支还没应用时，
/// 另一个检出切出的任务分支不能合进来，错误里带现有集成分支的 base_root 和下一步。
#[tokio::test]
async fn two_checkouts_of_one_repo_cannot_share_an_unapplied_integration() {
    let (user_root, parent) = (tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(parent.path()).await {
        return;
    }
    let (u, p) = (user_root.path(), parent.path());
    parent_with(p, &["a"]);
    let added = std::process::Command::new("git")
        .args(["worktree", "add", "-b", "side"])
        .arg(p.join("a-wt"))
        .current_dir(p.join("a"))
        .output()
        .unwrap();
    assert!(added.status.success(), "{added:?}");
    let mut base_roots = Vec::new();
    for (repo, name) in [("a", "fa"), ("a-wt", "fw")] {
        let resolved = resolve(u, p, Some(repo)).await.unwrap();
        branch_create(u, "t1", &resolved.origin_root, name, None, false, None)
            .await
            .unwrap();
        let got = take(u, &resolved, name).await;
        std::fs::write(
            overlay_dir(&got.scope_id).join("app.txt"),
            format!("{repo}\n"),
        )
        .unwrap();
        release(u, &got.scope_id, true, "work").await.unwrap();
        base_roots.push(resolved.origin_root);
    }
    branch_merge(u, "t1", None, "fa", "").await.unwrap();
    let err = branch_merge(u, "t1", None, "fw", "").await.unwrap_err();
    assert_eq!(err.code, ERROR_INTEGRATION_BASE_MISMATCH);
    assert!(
        err.message.contains(&base_roots[0].display().to_string()),
        "{}",
        err.message
    );
    assert!(
        err.message.contains("branch_delete integration"),
        "{}",
        err.message
    );
}

#[tokio::test]
async fn sandbox_cannot_write_other_repos_under_the_exec_root() {
    let (user_root, parent) = (tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(parent.path()).await {
        return;
    }
    let (u, p) = (user_root.path(), parent.path());
    parent_with(p, &["a", "b"]);
    let resolved = resolve(u, p, Some("a")).await.unwrap();
    branch_create(u, "t1", &resolved.origin_root, "fa", None, false, None)
        .await
        .unwrap();
    let got = take(u, &resolved, "fa").await;
    let own = overlay_dir(&got.scope_id).join("app.txt");
    assert_eq!(write_denial(&got.scope_id, &own), None);
    let other = write_denial(&got.scope_id, &p.join("b/app.txt")).unwrap();
    assert!(other.starts_with(ERROR_REPO_SCOPE));
    assert_eq!(
        write_denial(&got.scope_id, &p.parent().unwrap().join("x")),
        None
    );
    release(u, &got.scope_id, true, "").await.unwrap();
    assert_eq!(write_denial(&got.scope_id, &p.join("b/app.txt")), None);
}

#[test]
fn shadow_count_skips_nested_repos_and_names_the_biggest_dirs() {
    let mut candidates: Vec<String> = (0..3).map(|i| format!("big/{i}.txt")).collect();
    candidates.extend([
        "nested/".to_string(),
        "small/x.txt".into(),
        "root.txt".into(),
    ]);
    assert_eq!(new_file_count(&candidates), 5);
    assert_eq!(
        top_dirs(&candidates),
        "big/（3 个）、(项目根)/（1 个）、small/（1 个）"
    );
}

#[tokio::test]
async fn shadow_snapshot_excludes_renamed_target_dirs_before_counting() {
    let (user_root, project) = (tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(project.path()).await {
        return;
    }
    let (u, p) = (user_root.path(), project.path());
    std::fs::write(p.join("app.txt"), "x\n").unwrap();
    for dir in ["target-dev/debug", ".cargo-home", "wt-target", "gate_check"] {
        std::fs::create_dir_all(p.join(dir)).unwrap();
        std::fs::write(p.join(dir).join("artifact.bin"), "noise\n").unwrap();
    }
    let created = branch_create(u, "t1", p, "a", None, false, None)
        .await
        .unwrap();
    assert_eq!(created.shadow.expect("shadow snapshot").files, 1);
}
