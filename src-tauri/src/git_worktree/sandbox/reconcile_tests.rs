//! 归还写记录撞上 `database is locked`：重试成功、重试用尽不留半截状态，以及启动 / 入口对账。

use std::path::Path;
use std::time::Duration;

use tempfile::tempdir;

use super::branches::full_name;
use super::pool::SandboxAcquired;
use super::reconcile::reconcile;
use super::store_retry::injected::{inject_busy, remaining};
use super::store_retry::{STEP_SLOT_RECORD, STORE_RETRY};
use super::tests::{git, git_available, init_repo, overlay_dir};
use super::*;
use crate::storage::db::subagent_branch::{self as rows, STATE_MERGED, STATE_OPEN};
use crate::storage::db::subagent_sandbox::{self as store, STATE_BUSY, STATE_FREE, STATE_HELD};

const THREAD: &str = "t1";

async fn take(u: &Path, r: &Path, branch: &str) -> SandboxAcquired {
    match acquire(u, THREAD, r, Some(branch), None, Duration::ZERO)
        .await
        .unwrap()
    {
        AcquireOutcome::Acquired(acquired) => acquired,
        AcquireOutcome::Queued(queued) => panic!("unexpected queue: {queued:?}"),
    }
}

/// 两个任务分支改同一个文件：合 a 成功，合 b 冲突，集成分支记下待解决 `b`。
async fn conflicted(u: &Path, r: &Path) {
    for (name, content) in [("a", "from a\n"), ("b", "from b\n")] {
        branch_create(u, THREAD, r, name, None, false, None)
            .await
            .unwrap();
        let got = take(u, r, name).await;
        std::fs::write(overlay_dir(&got.scope_id).join("app.txt"), content).unwrap();
        release(u, &got.scope_id, true, name).await.unwrap();
    }
    branch_merge(u, THREAD, Some(r), "a", "").await.unwrap();
    let outcome = branch_merge(u, THREAD, Some(r), "b", "").await.unwrap();
    assert!(matches!(outcome, BranchMergeOutcome::Conflict { .. }));
    assert!(row(u, "integration").pending.is_some());
}

/// 派子代理到集成分支并写好解决结果（还没归还）。
async fn resolving(u: &Path, r: &Path) -> SandboxAcquired {
    let fixer = take(u, r, "integration").await;
    assert_eq!(fixer.merging.as_deref(), Some("b"));
    std::fs::write(
        overlay_dir(&fixer.scope_id).join("app.txt"),
        "from a and b\n",
    )
    .unwrap();
    fixer
}

fn row(u: &Path, name: &str) -> rows::BranchRow {
    super::branches::find(u, THREAD, name).unwrap()
}

fn integration_slot(u: &Path) -> store::SlotRow {
    let integration = full_name(THREAD, "integration");
    let conn = crate::storage::db::open_user_db(u).unwrap();
    store::list_all(&conn)
        .unwrap()
        .into_iter()
        .find(|slot| slot.branch.as_deref() == Some(integration.as_str()))
        .unwrap_or_else(|| panic!("no slot holds the integration branch"))
}

fn merged_into_integration(r: &Path, name: &str) -> bool {
    let mut cmd = std::process::Command::new("git");
    cmd.current_dir(r).args([
        "merge-base",
        "--is-ancestor",
        &full_name(THREAD, name),
        &full_name(THREAD, "integration"),
    ]);
    crate::process::no_window::apply_std(&mut cmd);
    cmd.status().unwrap().success()
}

#[tokio::test]
async fn release_record_retries_after_busy_then_succeeds() {
    if !git_available() {
        return;
    }
    let (user_root, repo) = (tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let (u, r) = (user_root.path(), repo.path());
    conflicted(u, r).await;
    let fixer = resolving(u, r).await;

    inject_busy(u, STEP_SLOT_RECORD, STORE_RETRY.attempts - 1);
    release(u, &fixer.scope_id, true, "resolve").await.unwrap();
    assert_eq!(remaining(u, STEP_SLOT_RECORD), 0);
    assert!(row(u, "integration").pending.is_none());
    assert_eq!(row(u, "b").state, STATE_MERGED);
    assert_eq!(integration_slot(u).state, STATE_HELD);
}

/// 重试用尽：槽位记录与待解决都没动（不留半截），槽位不再算本进程在用；
/// 入口对账（`branch_list`）看到 git 上已合完，清掉待解决并把槽位回收为空闲。
#[tokio::test]
async fn release_record_exhausted_leaves_reconcilable_state() {
    if !git_available() {
        return;
    }
    let (user_root, repo) = (tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let (u, r) = (user_root.path(), repo.path());
    conflicted(u, r).await;
    let fixer = resolving(u, r).await;

    inject_busy(u, STEP_SLOT_RECORD, STORE_RETRY.attempts);
    let error = release(u, &fixer.scope_id, true, "resolve")
        .await
        .unwrap_err();
    assert_eq!(error.code, ERROR_STORE_FAILED);
    assert_eq!(remaining(u, STEP_SLOT_RECORD), 0);
    assert!(merged_into_integration(r, "b"), "合并已经提交进集成分支");
    assert!(row(u, "integration").pending.is_some());
    assert_eq!(row(u, "b").state, STATE_OPEN);
    let slot = integration_slot(u);
    assert_eq!(slot.state, STATE_BUSY);
    assert!(!owns(slot.scope_id.as_deref().unwrap()));

    let listed = branch_list(u, THREAD).await.unwrap();
    let view = listed
        .branches
        .iter()
        .find(|view| view.name == "integration")
        .unwrap();
    assert!(view.pending_merge.is_none());
    assert!(view.slot_state.is_none());
    assert_eq!(row(u, "b").state, STATE_MERGED);
    assert_eq!(
        integration_slot_state(u),
        None,
        "槽位已回到空闲、不再检出集成分支"
    );
    // 之后可以再派子代理到集成分支、合并下一个分支。
    let again = take(u, r, "integration").await;
    release(u, &again.scope_id, true, "").await.unwrap();
}

/// 空闲槽位清掉了 `branch`，按分支找不到；返回检出集成分支的槽位状态。
fn integration_slot_state(u: &Path) -> Option<String> {
    let integration = full_name(THREAD, "integration");
    let conn = crate::storage::db::open_user_db(u).unwrap();
    store::list_all(&conn)
        .unwrap()
        .into_iter()
        .find(|slot| slot.branch.as_deref() == Some(integration.as_str()))
        .map(|slot| slot.state)
}

#[tokio::test]
async fn reconcile_clears_pending_when_tip_is_ancestor() {
    if !git_available() {
        return;
    }
    let (user_root, repo) = (tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let (u, r) = (user_root.path(), repo.path());
    conflicted(u, r).await;
    // 合并在宿主之外完成（例如上一版本归还时记录没写上）：git 上已合进来，记录还是待解决。
    // 集成分支检出在 held 的槽位里，不能在仓库里 switch：直接造合并提交、移动 ref。
    let integration = full_name(THREAD, "integration");
    let tree = format!("{integration}^{{tree}}");
    let b = full_name(THREAD, "b");
    let merge = git(
        r,
        &[
            "commit-tree",
            &tree,
            "-p",
            &integration,
            "-p",
            &b,
            "-m",
            "merge b",
        ],
    );
    git(
        r,
        &["update-ref", &format!("refs/heads/{integration}"), &merge],
    );
    assert!(merged_into_integration(r, "b"));

    let done = reconcile(u, None).await;
    assert_eq!(done.pending_cleared, 1);
    assert_eq!(done.cleared, ["b"]);
    assert_eq!(done.slots_freed, 0, "held 的槽位不是孤儿，不动");
    assert!(row(u, "integration").pending.is_none());
    assert_eq!(row(u, "b").state, STATE_MERGED);
    assert_eq!(integration_slot(u).state, STATE_HELD);
}

/// 来源还没合进来：待解决保留；没有子代理在跑的 busy 槽位照样回收为空闲。
#[tokio::test]
async fn reconcile_keeps_pending_when_tip_is_not_ancestor() {
    if !git_available() {
        return;
    }
    let (user_root, repo) = (tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let (u, r) = (user_root.path(), repo.path());
    conflicted(u, r).await;
    let quitter = take(u, r, "integration").await;
    inject_busy(u, STEP_SLOT_RECORD, STORE_RETRY.attempts);
    assert!(release(u, &quitter.scope_id, true, "").await.is_err());
    assert_eq!(integration_slot(u).state, STATE_BUSY);

    let done = reconcile(u, None).await;
    assert_eq!(done.pending_cleared, 0);
    assert_eq!(done.slots_freed, 1);
    assert!(!merged_into_integration(r, "b"));
    assert_eq!(
        row(u, "integration").pending.map(|p| p.name).as_deref(),
        Some("b")
    );
    assert_eq!(integration_slot_state(u), None);
    let blocked = super::integration::merge(u, THREAD, Some(r), "a", "")
        .await
        .unwrap_err();
    assert_eq!(blocked.code, ERROR_INTEGRATION_PENDING);
}

/// 子代理正在集成分支上跑（本进程在用）：即使合并已提交，也不清待解决、不释放槽位，留给它归还时收尾。
#[tokio::test]
async fn reconcile_skips_slot_with_active_run() {
    if !git_available() {
        return;
    }
    let (user_root, repo) = (tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let (u, r) = (user_root.path(), repo.path());
    conflicted(u, r).await;
    let fixer = resolving(u, r).await;
    let dir = overlay_dir(&fixer.scope_id);
    git(&dir, &["add", "-A"]);
    git(&dir, &["commit", "-q", "--no-edit"]);
    assert!(merged_into_integration(r, "b"));

    let done = reconcile(u, None).await;
    assert_eq!(done.skipped_active, 1);
    assert_eq!(done.pending_cleared, 0);
    assert_eq!(done.slots_freed, 0);
    assert!(row(u, "integration").pending.is_some());
    let slot = integration_slot(u);
    assert_eq!(slot.state, STATE_BUSY);
    assert_eq!(slot.scope_id.as_deref(), Some(fixer.scope_id.as_str()));
    assert_eq!(
        std::fs::read_to_string(dir.join("app.txt")).unwrap(),
        "from a and b\n"
    );

    release(u, &fixer.scope_id, true, "resolve").await.unwrap();
    assert!(row(u, "integration").pending.is_none());
    assert_ne!(integration_slot(u).state, STATE_FREE);
}
