//! 归还沙箱时「本对话改动」的交接（E2）：工作树外已落盘的改动迁给父对话，工作树里的只在分支上。

use std::time::Duration;

use rusqlite::params;
use tempfile::tempdir;

use super::tests::{git_available, init_repo, overlay_dir};
use super::*;
use crate::edit_cache::{list_changes, snapshot_before_write};

const PARENT: &str = "thread-handover";

fn insert_thread(user_root: &Path, id: &str) {
    let conn = crate::storage::db::open_user_db(user_root).unwrap();
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, workspace_uuid) \
         VALUES (?1, 'T', '{}', '1', NULL)",
        params![id],
    )
    .unwrap();
}

async fn take(user_root: &Path, repo: &Path) -> String {
    match acquire(user_root, PARENT, repo, None, None, Duration::ZERO)
        .await
        .unwrap()
    {
        AcquireOutcome::Acquired(acquired) => acquired.scope_id,
        AcquireOutcome::Queued(queued) => panic!("unexpected queue: {queued:?}"),
    }
}

/// 子代理进程异常退出（或归还时 git 失败）没走 release：启动回收 / 池满回收时同样交接，
/// 不留作用域孤儿记录，也不把分支上的改动塞给父对话。
#[tokio::test]
async fn recovery_of_an_abandoned_slot_hands_edits_over() {
    if !git_available() {
        return;
    }
    let (user_root, repo, outside) = (tempdir().unwrap(), tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    insert_thread(user_root.path(), PARENT);
    let scope = take(user_root.path(), repo.path()).await;
    let inside = overlay_dir(&scope).join("app.txt");
    snapshot_before_write(user_root.path(), &scope, &inside).unwrap();
    std::fs::write(&inside, "branch only\n").unwrap();
    let notes = outside.path().join("notes.txt");
    std::fs::write(&notes, "before\n").unwrap();
    snapshot_before_write(user_root.path(), &scope, &notes).unwrap();
    std::fs::write(&notes, "after\n").unwrap();
    // 模拟进程退出：内存登记全没了，库里还是 busy。
    set_live(&scope, false);
    super::super::registry().lock().unwrap().remove(&scope);

    recover(user_root.path()).await;

    let changes = list_changes(user_root.path(), PARENT);
    assert_eq!(changes.len(), 1);
    assert!(changes[0].path.ends_with("notes.txt"));
    assert!(list_changes(user_root.path(), &scope).is_empty());
}

#[tokio::test]
async fn release_with_deleted_parent_leaves_files_as_written() {
    if !git_available() {
        return;
    }
    let (user_root, repo, outside) = (tempdir().unwrap(), tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    // 父对话从未入库（等同已删除）：交接不迁移，作用域记录清掉，磁盘内容保持写后状态。
    let scope = take(user_root.path(), repo.path()).await;
    let notes = outside.path().join("notes.txt");
    std::fs::write(&notes, "before\n").unwrap();
    snapshot_before_write(user_root.path(), &scope, &notes).unwrap();
    std::fs::write(&notes, "after\n").unwrap();

    release(user_root.path(), &scope, false, "work")
        .await
        .unwrap();

    assert!(list_changes(user_root.path(), PARENT).is_empty());
    assert!(list_changes(user_root.path(), &scope).is_empty());
    assert_eq!(std::fs::read_to_string(&notes).unwrap(), "after\n");
}

#[tokio::test]
async fn release_hands_outside_edits_to_parent_and_drops_branch_edits() {
    if !git_available() {
        return;
    }
    let (user_root, repo, outside) = (tempdir().unwrap(), tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    insert_thread(user_root.path(), PARENT);
    let acquired = match acquire(
        user_root.path(),
        PARENT,
        repo.path(),
        None,
        None,
        Duration::ZERO,
    )
    .await
    .unwrap()
    {
        AcquireOutcome::Acquired(acquired) => acquired,
        AcquireOutcome::Queued(queued) => panic!("unexpected queue: {queued:?}"),
    };
    let scope = acquired.scope_id.clone();

    // 工作树里的改动：只在分支上，分支放弃时父工作区里根本没有它。
    let inside = overlay_dir(&scope).join("app.txt");
    snapshot_before_write(user_root.path(), &scope, &inside).unwrap();
    std::fs::write(&inside, "branch only\n").unwrap();
    // 工作树外的改动：已经写进用户磁盘。
    let notes = outside.path().join("notes.txt");
    std::fs::write(&notes, "before\n").unwrap();
    snapshot_before_write(user_root.path(), &scope, &notes).unwrap();
    std::fs::write(&notes, "after\n").unwrap();

    release(user_root.path(), &scope, false, "work")
        .await
        .unwrap();

    let changes = list_changes(user_root.path(), PARENT);
    assert_eq!(changes.len(), 1, "only the outside edit reaches the parent");
    assert!(changes[0].path.ends_with("notes.txt"));
    assert!(list_changes(user_root.path(), &scope).is_empty());
}
