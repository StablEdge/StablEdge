//! xlsx 落盘顺序：整批失败不留任何痕迹；成功时写前基线（`pre_write`）与 edit_cache 快照一一对应。

use std::path::Path;

use super::commit_applied_xlsx;
use crate::commands::error::SerializableError;
#[cfg(feature = "gui")]
use crate::commands::office::OFFICE_MANUAL_THREAD_ID;
use crate::office_version::{content_hash, list_versions};
use crate::office_worker::worker_codes::{OFFICE_SHEET_NOT_FOUND, OFFICE_XLSX_BASE_CHANGED};

const THREAD: &str = "thread-xlsx-commit";
const ACTION: &str = "填表";
/// 与 `office_version::constants::PRE_WRITE_ACTION_NAME` 一致（该模块私有）。
const PRE_WRITE_ACTION: &str = "pre_write";
const ORIGINAL: &[u8] = b"original-workbook";
const FIRST_WRITE: &[u8] = b"agent-workbook-1";
const SECOND_WRITE: &[u8] = b"agent-workbook-2";

async fn commit(user_root: &Path, target: &Path, content: &[u8]) {
    commit_applied_xlsx(
        user_root,
        target,
        Some(THREAD),
        ACTION,
        None,
        ready(content),
    )
    .await
    .expect("commit");
}

/// worker 成功产出工作簿的替身。
fn ready(content: &[u8]) -> std::future::Ready<Result<Vec<u8>, SerializableError>> {
    std::future::ready(Ok(content.to_vec()))
}

fn pre_write_count(user_root: &Path, target: &Path) -> usize {
    list_versions(user_root, THREAD, &target.to_string_lossy())
        .expect("versions")
        .iter()
        .filter(|v| v.action_name == PRE_WRITE_ACTION)
        .count()
}

#[tokio::test]
async fn failed_change_set_leaves_no_snapshot_baseline_or_write() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let target = temp.path().join("book.xlsx");
    std::fs::write(&target, ORIGINAL).expect("seed");

    let failed = std::future::ready(Err(SerializableError::new(
        OFFICE_SHEET_NOT_FOUND,
        "ops[0]: sheet not found",
    )));
    let err = commit_applied_xlsx(&user_root, &target, Some(THREAD), ACTION, None, failed)
        .await
        .expect_err("worker failure");

    assert_eq!(err.code, OFFICE_SHEET_NOT_FOUND);
    assert_eq!(std::fs::read(&target).expect("read"), ORIGINAL);
    assert!(crate::edit_cache::list_changes(&user_root, THREAD).is_empty());
    assert!(list_versions(&user_root, THREAD, &target.to_string_lossy())
        .expect("versions")
        .is_empty());
}

#[tokio::test]
async fn successful_writes_keep_one_snapshot_matching_the_pre_write_baseline() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let target = temp.path().join("book.xlsx");
    std::fs::write(&target, ORIGINAL).expect("seed");
    let original_hash = content_hash(&target).expect("hash");

    commit(&user_root, &target, FIRST_WRITE).await;
    commit(&user_root, &target, SECOND_WRITE).await;

    assert_eq!(std::fs::read(&target).expect("read"), SECOND_WRITE);
    // 两次写只有一份写前基线、一条待审改动。
    assert_eq!(pre_write_count(&user_root, &target), 1);
    let changes = crate::edit_cache::list_changes(&user_root, THREAD);
    assert_eq!(changes.len(), 1);
    assert_eq!(
        serde_json::to_value(changes[0].kind).expect("kind"),
        serde_json::json!("modified")
    );
    let baseline = list_versions(&user_root, THREAD, &target.to_string_lossy())
        .expect("versions")
        .into_iter()
        .find(|v| v.action_name == PRE_WRITE_ACTION)
        .expect("pre_write");
    assert_eq!(baseline.after_hash, original_hash);

    // 撤回待审改动后，文件回到的正是写前基线那份内容。
    let undo = crate::edit_cache::undo_changes(&user_root, THREAD, None, |_| true);
    assert_eq!(undo.restored, 1);
    assert_eq!(content_hash(&target).expect("hash"), baseline.after_hash);
}

#[tokio::test]
async fn manual_save_without_thread_records_neither_snapshot_nor_baseline() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let target = temp.path().join("book.xlsx");
    std::fs::write(&target, ORIGINAL).expect("seed");
    commit_applied_xlsx(&user_root, &target, None, ACTION, None, ready(FIRST_WRITE))
        .await
        .expect("manual save");

    assert_eq!(std::fs::read(&target).expect("read"), FIRST_WRITE);
    assert!(crate::edit_cache::list_changes(&user_root, THREAD).is_empty());
    assert_eq!(pre_write_count(&user_root, &target), 0);
}

/// 编辑器手动保存的作用域只有图形版的 Office 编辑器用，随 `commands::office` 门控。
#[cfg(feature = "gui")]
#[tokio::test]
async fn editor_manual_scope_skips_edit_cache_snapshot() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let target = temp.path().join("book.xlsx");
    std::fs::write(&target, ORIGINAL).expect("seed");
    let base_hash = content_hash(&target).expect("hash");

    commit_applied_xlsx(
        &user_root,
        &target,
        Some(OFFICE_MANUAL_THREAD_ID),
        ACTION,
        Some(&base_hash),
        ready(FIRST_WRITE),
    )
    .await
    .expect("editor save");

    assert_eq!(std::fs::read(&target).expect("read"), FIRST_WRITE);
    assert!(crate::edit_cache::list_changes(&user_root, OFFICE_MANUAL_THREAD_ID).is_empty());
}

#[tokio::test]
async fn stale_base_hash_is_rejected_before_baseline_and_write() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let target = temp.path().join("book.xlsx");
    std::fs::write(&target, ORIGINAL).expect("seed");
    let opened_hash = content_hash(&target).expect("hash");
    std::fs::write(&target, SECOND_WRITE).expect("agent changed it");

    let err = commit_applied_xlsx(
        &user_root,
        &target,
        Some(THREAD),
        ACTION,
        Some(&opened_hash),
        ready(FIRST_WRITE),
    )
    .await
    .expect_err("base changed");

    assert_eq!(err.code, OFFICE_XLSX_BASE_CHANGED);
    assert_eq!(std::fs::read(&target).expect("read"), SECOND_WRITE);
    assert!(crate::edit_cache::list_changes(&user_root, THREAD).is_empty());
    assert_eq!(pre_write_count(&user_root, &target), 0);
}
