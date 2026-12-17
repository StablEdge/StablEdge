//! 5b 分支工作流：建分支、派回原槽位、合并 / 冲突 / 解决、应用到执行根目录、对话删除后的清理。

use std::path::Path;
use std::time::Duration;

use tempfile::tempdir;

use super::branches::full_name;
use super::integration::STRATEGY_SQUASH;
use super::pool::SandboxAcquired;
use super::tests::{git, git_available, init_repo, overlay_dir};
use super::*;
use crate::storage::db::subagent_branch::{self as rows, STATE_MERGED};

/// git 项目不涉及影子仓库排除规则：测试里省掉最后一个参数。
async fn branch_create(
    user_root: &Path,
    thread: &str,
    repo: &Path,
    name: &str,
    base: Option<&str>,
    include_uncommitted: bool,
) -> Result<BranchCreated, WorktreeError> {
    super::branch_create(
        user_root,
        thread,
        repo,
        name,
        base,
        include_uncommitted,
        None,
    )
    .await
}

async fn take(
    user_root: &Path,
    thread: &str,
    repo: &Path,
    branch: &str,
) -> Result<SandboxAcquired, WorktreeError> {
    match acquire(user_root, thread, repo, Some(branch), None, Duration::ZERO).await? {
        AcquireOutcome::Acquired(acquired) => Ok(acquired),
        AcquireOutcome::Queued(queued) => panic!("unexpected queue: {queued:?}"),
    }
}

/// 子代理在分支 `branch` 上把 `file` 写成 `content`，交付（槽位 held）。
async fn work(
    user_root: &Path,
    thread: &str,
    repo: &Path,
    branch: &str,
    file: &str,
    content: &str,
) {
    let got = take(user_root, thread, repo, branch).await.unwrap();
    std::fs::write(overlay_dir(&got.scope_id).join(file), content).unwrap();
    release(user_root, &got.scope_id, true, "work")
        .await
        .unwrap();
}

fn read(repo: &Path, file: &str) -> String {
    std::fs::read_to_string(repo.join(file))
        .unwrap()
        .replace("\r\n", "\n")
}

/// 本对话的分支记录（单仓库：集成分支只有一条，多条时 `find` 返回 `repo_required`）。
fn row(user_root: &Path, thread: &str, name: &str) -> rows::BranchRow {
    super::branches::find(user_root, thread, name).unwrap()
}

#[tokio::test]
async fn branch_names_are_per_thread_and_one_writer_per_branch() {
    if !git_available() {
        return;
    }
    let (user_root, repo) = (tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let (u, r) = (user_root.path(), repo.path());

    let created = branch_create(u, "t1", r, "feat-a", None, false)
        .await
        .unwrap();
    assert_eq!(created.branch, full_name("t1", "feat-a"));
    assert!(!created.base_dirty);
    let dup = branch_create(u, "t1", r, "feat-a", None, false)
        .await
        .unwrap_err();
    assert_eq!(dup.code, ERROR_BRANCH_EXISTS);
    assert!(branch_create(u, "t1", r, "integration", None, false)
        .await
        .is_err());
    let other = take(u, "t2", r, "feat-a").await.unwrap_err();
    assert_eq!(other.code, ERROR_UNKNOWN_BRANCH);

    let first = take(u, "t1", r, "feat-a").await.unwrap();
    assert!(!first.reused);
    let busy = take(u, "t1", r, "feat-a").await.unwrap_err();
    assert_eq!(busy.code, ERROR_BRANCH_BUSY);
    std::fs::write(overlay_dir(&first.scope_id).join("app.txt"), "a\n").unwrap();
    let released = release(u, &first.scope_id, true, "a").await.unwrap();
    assert!(released.held);

    // 返工派回 held 的原槽位，上一轮的提交还在。
    let again = take(u, "t1", r, "feat-a").await.unwrap();
    assert!(again.reused);
    assert_eq!(again.slot, first.slot);
    assert_eq!(read(&overlay_dir(&again.scope_id), "app.txt"), "a\n");
    release(u, &again.scope_id, true, "").await.unwrap();

    let listed = branch_list(u, "t1").await.unwrap();
    assert_eq!(listed.branches.len(), 1);
    assert_eq!(listed.branches[0].commits, 1);
    assert_eq!(listed.branches[0].slot_state.as_deref(), Some("held"));
    assert!(branch_list(u, "t2").await.unwrap().branches.is_empty());

    branch_delete(u, "t1", "feat-a", None).await.unwrap();
    assert!(git(r, &["branch", "--list", &created.branch]).is_empty());
    assert!(branch_list(u, "t1").await.unwrap().branches.is_empty());
}

#[tokio::test]
async fn merge_conflict_is_aborted_then_resolved_on_the_integration_branch() {
    if !git_available() {
        return;
    }
    let (user_root, repo) = (tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let (u, r) = (user_root.path(), repo.path());
    for name in ["a", "b", "c"] {
        branch_create(u, "t1", r, name, None, false).await.unwrap();
    }
    work(u, "t1", r, "a", "app.txt", "from a\n").await;
    work(u, "t1", r, "b", "app.txt", "from b\n").await;
    work(u, "t1", r, "c", "c.txt", "c\n").await;

    let merged = branch_merge(u, "t1", Some(r), "a", "").await.unwrap();
    assert!(matches!(merged, BranchMergeOutcome::Merged { commits, .. } if commits >= 2));
    let integration = full_name("t1", "integration");
    let before = git(r, &["rev-parse", &integration]);

    let BranchMergeOutcome::Conflict { conflict_files, .. } =
        branch_merge(u, "t1", Some(r), "b", "merge").await.unwrap()
    else {
        panic!("expected conflict");
    };
    assert_eq!(conflict_files, ["app.txt"]);
    assert_eq!(git(r, &["rev-parse", &integration]), before);
    assert_eq!(read(r, "app.txt"), "base\n");
    assert!(git(r, &["status", "--porcelain"]).is_empty());
    let blocked = branch_merge(u, "t1", Some(r), "c", "").await.unwrap_err();
    assert_eq!(blocked.code, ERROR_INTEGRATION_PENDING);

    // 派子代理到集成分支：宿主重新发起合并，冲突标记留给它；没改完就归还，合并中止、仍待解决。
    let quitter = take(u, "t1", r, "integration").await.unwrap();
    assert_eq!(quitter.conflict_files, ["app.txt"]);
    release(u, &quitter.scope_id, true, "").await.unwrap();
    assert!(row(u, "t1", "integration").pending.is_some());
    assert_eq!(git(r, &["rev-parse", &integration]), before);

    let fixer = take(u, "t1", r, "integration").await.unwrap();
    assert_eq!(fixer.conflict_files, ["app.txt"]);
    assert_eq!(fixer.merging.as_deref(), Some("b"));
    std::fs::write(
        overlay_dir(&fixer.scope_id).join("app.txt"),
        "from a and b\n",
    )
    .unwrap();
    release(u, &fixer.scope_id, true, "resolve").await.unwrap();
    assert!(row(u, "t1", "integration").pending.is_none());
    assert_eq!(row(u, "t1", "b").state, STATE_MERGED);
    let b = full_name("t1", "b");
    git(r, &["merge-base", "--is-ancestor", &b, &integration]);

    let squashed = branch_merge(u, "t1", Some(r), "c", STRATEGY_SQUASH)
        .await
        .unwrap();
    assert!(matches!(squashed, BranchMergeOutcome::Merged { .. }));
    let c = full_name("t1", "c");
    let mut cmd = std::process::Command::new("git");
    cmd.current_dir(r)
        .args(["merge-base", "--is-ancestor", &c, &integration]);
    crate::process::no_window::apply_std(&mut cmd);
    assert!(!cmd.status().unwrap().success(), "squash 不保留 c 的历史");
    assert_eq!(git(r, &["show", &format!("{integration}:c.txt")]), "c");
}

/// 合并两个分支后应用：不提交，进本对话改动，能按批次撤销。
async fn integrate(u: &Path, r: &Path) {
    branch_create(u, "t1", r, "a", None, false).await.unwrap();
    work(u, "t1", r, "a", "app.txt", "from a\n").await;
    branch_create(u, "t1", r, "b", None, false).await.unwrap();
    work(u, "t1", r, "b", "new.txt", "new\n").await;
    // 卡片上的合并不带执行根目录：用分支记录里的 base_root。
    branch_merge(u, "t1", None, "a", "").await.unwrap();
    branch_merge(u, "t1", None, "b", "").await.unwrap();
}

#[tokio::test]
async fn apply_writes_uncommitted_changes_that_undo_by_batch() {
    if !git_available() {
        return;
    }
    let (user_root, repo) = (tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let (u, r) = (user_root.path(), repo.path());
    integrate(u, r).await;
    let head = git(r, &["rev-parse", "HEAD"]);

    let ApplyOutcome::Applied {
        mut files,
        batch_id,
        committed,
        ..
    } = apply(u, "t1", ApplyOptions::default()).await.unwrap()
    else {
        panic!("expected applied");
    };
    files.sort();
    assert_eq!(files, ["app.txt", "new.txt"]);
    assert!(!committed);
    assert_eq!(git(r, &["rev-parse", "HEAD"]), head);
    assert_eq!(read(r, "app.txt"), "from a\n");
    assert_eq!(read(r, "new.txt"), "new\n");
    assert_eq!(crate::edit_cache::list_changes(u, "t1").len(), 2);
    let batch_id = batch_id.unwrap();
    assert_eq!(crate::edit_cache::list_batches(u, "t1")[0].id, batch_id);

    let undone = crate::edit_cache::undo_batch(u, "t1", &batch_id, None, |_| true);
    assert_eq!(undone.restored, 2);
    assert_eq!(read(r, "app.txt"), "base\n");
    assert!(!r.join("new.txt").exists());
    assert!(git(r, &["status", "--porcelain"]).is_empty());
}

#[tokio::test]
async fn apply_refuses_overlapping_edits_and_switched_branches() {
    if !git_available() {
        return;
    }
    let (user_root, repo) = (tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let (u, r) = (user_root.path(), repo.path());
    integrate(u, r).await;

    std::fs::write(r.join("app.txt"), "user edit\n").unwrap();
    let outcome = apply(u, "t1", ApplyOptions::default()).await.unwrap();
    assert!(
        matches!(outcome, ApplyOutcome::WorkspaceConflict { ref files } if files == &["app.txt"])
    );
    assert_eq!(read(r, "app.txt"), "user edit\n");
    assert!(!r.join("new.txt").exists());
    git(r, &["checkout", "--", "app.txt"]);

    // 用户切走分支后提交了别的文件：不覆盖就不应用；确认后先把 HEAD 合进集成分支再应用。
    git(r, &["switch", "-q", "-c", "other"]);
    std::fs::write(r.join("user.txt"), "u\n").unwrap();
    git(r, &["add", "user.txt"]);
    git(r, &["commit", "-q", "-m", "user"]);
    let changed = apply(u, "t1", ApplyOptions::default()).await.unwrap();
    assert!(
        matches!(changed, ApplyOutcome::BaseBranchChanged { current_branch: Some(ref b), .. } if b == "other")
    );
    let options = ApplyOptions {
        target_branch_override: true,
        ..Default::default()
    };
    let ApplyOutcome::Applied { mut files, .. } = apply(u, "t1", options).await.unwrap() else {
        panic!("expected applied");
    };
    files.sort();
    assert_eq!(files, ["app.txt", "new.txt"]);
    assert_eq!(read(r, "user.txt"), "u\n");

    let missing = ApplyOptions {
        target_root: Some(r.join("gone")),
        ..Default::default()
    };
    // 已应用的集成分支状态为 applied，再应用一次仍检查目录。
    assert!(matches!(
        apply(u, "t1", missing).await.unwrap(),
        ApplyOutcome::BaseRootMissing { .. }
    ));
}

#[tokio::test]
async fn include_uncommitted_and_orphan_purge() {
    if !git_available() {
        return;
    }
    let (user_root, repo) = (tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let (u, r) = (user_root.path(), repo.path());
    std::fs::write(r.join("app.txt"), "dirty\n").unwrap();

    let plain = branch_create(u, "alive", r, "plain", None, false)
        .await
        .unwrap();
    assert!(plain.base_dirty);
    assert_eq!(plain.dirty_files, ["app.txt"]);
    let carried = branch_create(u, "alive", r, "carried", None, true)
        .await
        .unwrap();
    assert!(carried.included_uncommitted && !carried.base_dirty);
    assert_eq!(
        git(r, &["show", &format!("{}:app.txt", carried.branch)]),
        "dirty"
    );
    assert_eq!(read(r, "app.txt"), "dirty\n");
    assert_eq!(git(r, &["status", "--porcelain"]), "M app.txt");

    let gone = branch_create(u, "gone", r, "x", None, false).await.unwrap();
    work(u, "gone", r, "x", "x.txt", "x\n").await;
    {
        let conn = crate::storage::db::open_user_db(u).unwrap();
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at) VALUES ('alive', '', '{}', 0)",
            [],
        )
        .unwrap();
    }
    assert_eq!(purge_orphans(u).await, 1);
    assert!(git(r, &["branch", "--list", &gone.branch]).is_empty());
    assert_eq!(branch_list(u, "alive").await.unwrap().branches.len(), 2);
}
