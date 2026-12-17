//! 版本列表与恢复的边界测试：未知版本、目标文件缺失、错对话作用域、跨对话按记录作用域恢复、
//! 恢复后再写的基线判断，以及容量满时 `pre_restore` 不被立即裁掉。

use super::constants::{
    DEFAULT_MAX_OFFICE_VERSIONS, MANUAL_SAVE_THREAD_ID, PRE_RESTORE_ACTION_NAME,
    PRE_WRITE_ACTION_NAME,
};
use super::{
    list_all_versions, list_versions, record_current_version, record_pre_write_baseline,
    restore_version, OfficeVersionRecord, OfficeVersionRecordInput,
};
use std::path::Path;

const THREAD_ID: &str = "thread-listing";
const OTHER_THREAD_ID: &str = "thread-listing-other";
const TOOL_NAME: &str = "office_pptx";
const ACTION_NAME: &str = "apply_changes";
const UNKNOWN_VERSION_ID: &str = "999";

fn record(user_root: &Path, file: &Path, thread_id: &str) -> OfficeVersionRecord {
    record_current_version(
        user_root,
        OfficeVersionRecordInput {
            path: file.to_string_lossy().to_string(),
            thread_id: thread_id.to_string(),
            turn_id: None,
            tool_call_id: None,
            tool_name: TOOL_NAME.to_string(),
            action_name: ACTION_NAME.to_string(),
            before_hash: None,
        },
    )
    .expect("record")
    .expect("office record")
}

#[test]
fn list_versions_without_cache_dir_is_empty() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let file = temp.path().join("deck.pptx");
    let versions = list_versions(&user_root, THREAD_ID, &file.to_string_lossy()).expect("list");
    assert!(versions.is_empty());
}

#[test]
fn restoring_unknown_version_reports_not_restored_and_keeps_file() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let file = temp.path().join("deck.pptx");
    let path = file.to_string_lossy().to_string();
    std::fs::write(&file, b"v1").expect("write");
    record(&user_root, &file, THREAD_ID);
    std::fs::write(&file, b"current").expect("write current");

    let result = restore_version(&user_root, THREAD_ID, &path, UNKNOWN_VERSION_ID).expect("r");
    assert!(!result.restored);
    assert!(result.pre_restore_version_id.is_none());
    assert_eq!(std::fs::read(&file).expect("read"), b"current");
    assert_eq!(
        list_versions(&user_root, THREAD_ID, &path)
            .expect("l")
            .len(),
        1
    );
}

#[test]
fn restoring_into_missing_file_recreates_it_without_pre_restore() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let file = temp.path().join("doc.docx");
    let path = file.to_string_lossy().to_string();
    std::fs::write(&file, b"kept").expect("write");
    let only = record(&user_root, &file, THREAD_ID);
    std::fs::remove_file(&file).expect("remove");

    let result = restore_version(&user_root, THREAD_ID, &path, &only.version_id).expect("r");
    assert!(result.restored);
    assert!(result.pre_restore_version_id.is_none());
    assert_eq!(std::fs::read(&file).expect("read"), b"kept");
}

#[test]
fn restore_with_wrong_thread_finds_no_snapshot() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let file = temp.path().join("deck.pptx");
    let path = file.to_string_lossy().to_string();
    std::fs::write(&file, b"agent version").expect("write");
    let rec = record(&user_root, &file, THREAD_ID);
    std::fs::write(&file, b"current").expect("write current");

    let result = restore_version(&user_root, OTHER_THREAD_ID, &path, &rec.version_id).expect("r");
    assert!(!result.restored);
    assert_eq!(std::fs::read(&file).expect("read"), b"current");
}

#[test]
fn list_all_record_thread_restores_across_threads_and_pre_restore_stays_in_scope() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let file = temp.path().join("deck.pptx");
    let path = file.to_string_lossy().to_string();
    std::fs::write(&file, b"manual save").expect("write");
    record(&user_root, &file, MANUAL_SAVE_THREAD_ID);
    std::fs::write(&file, b"agent edit").expect("write agent");
    record(&user_root, &file, THREAD_ID);
    std::fs::write(&file, b"latest").expect("write latest");

    let all = list_all_versions(&user_root, &path).expect("list all");
    let manual = all
        .iter()
        .find(|v| v.thread_id == MANUAL_SAVE_THREAD_ID)
        .expect("manual version")
        .clone();
    // 编辑器按记录自带的 thread_id 恢复（EditorPane 传 version.threadId）。
    let result =
        restore_version(&user_root, &manual.thread_id, &path, &manual.version_id).expect("restore");
    assert!(result.restored);
    assert_eq!(std::fs::read(&file).expect("read"), b"manual save");

    let pre_id = result.pre_restore_version_id.expect("pre-restore");
    let manual_scope = list_versions(&user_root, MANUAL_SAVE_THREAD_ID, &path).expect("list");
    let pre = manual_scope
        .iter()
        .find(|v| v.version_id == pre_id)
        .expect("pre in manual scope");
    assert_eq!(pre.action_name, PRE_RESTORE_ACTION_NAME);
    assert_eq!(
        list_versions(&user_root, THREAD_ID, &path)
            .expect("l")
            .len(),
        1
    );
    assert_eq!(list_all_versions(&user_root, &path).expect("all").len(), 3);
}

#[test]
fn baseline_skips_non_office_files() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let file = temp.path().join("notes.txt");
    std::fs::write(&file, b"text").expect("write");
    let result = record_pre_write_baseline(&user_root, THREAD_ID, &file, TOOL_NAME).expect("ok");
    assert!(result.is_none());
    assert!(!user_root.exists());
}

#[test]
fn baseline_after_restore_to_latest_content_is_not_duplicated() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let file = temp.path().join("book.xlsx");
    let path = file.to_string_lossy().to_string();
    std::fs::write(&file, b"original").expect("write");
    let first = record_pre_write_baseline(&user_root, THREAD_ID, &file, TOOL_NAME).expect("b");
    assert!(first.is_some());

    // 恢复会把被覆盖的内容记成 pre_restore（最新版本）；恢复出的内容与它不同，下一次写要记新基线，
    // 记过之后内容不变就不再重复记。
    std::fs::write(&file, b"agent v1").expect("agent write");
    let base_id = first.expect("first").version_id;
    restore_version(&user_root, THREAD_ID, &path, &base_id).expect("restore");
    let again = record_pre_write_baseline(&user_root, THREAD_ID, &file, TOOL_NAME).expect("b2");
    assert!(again.is_some(), "restored content differs from pre_restore");
    let third = record_pre_write_baseline(&user_root, THREAD_ID, &file, TOOL_NAME).expect("b3");
    assert!(third.is_none());

    let baselines = list_versions(&user_root, THREAD_ID, &path)
        .expect("list")
        .into_iter()
        .filter(|v| v.action_name == PRE_WRITE_ACTION_NAME)
        .count();
    assert_eq!(baselines, 2);
}

#[test]
fn pre_restore_survives_pruning_at_capacity() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let file = temp.path().join("deck.pptx");
    let path = file.to_string_lossy().to_string();
    let mut newest = None;
    for index in 0..DEFAULT_MAX_OFFICE_VERSIONS {
        std::fs::write(&file, format!("v{index}")).expect("write");
        newest = Some(record(&user_root, &file, THREAD_ID).version_id);
    }
    std::fs::write(&file, b"unsaved current").expect("write current");

    let target = newest.expect("newest");
    let result = restore_version(&user_root, THREAD_ID, &path, &target).expect("restore");
    let pre_id = result.pre_restore_version_id.expect("pre-restore");
    let versions = list_versions(&user_root, THREAD_ID, &path).expect("list");
    assert_eq!(versions.len(), DEFAULT_MAX_OFFICE_VERSIONS);
    assert!(versions.iter().any(|v| v.version_id == pre_id));

    // 撤回恢复仍可拿回恢复前的内容。
    restore_version(&user_root, THREAD_ID, &path, &pre_id).expect("undo");
    assert_eq!(std::fs::read(&file).expect("read"), b"unsaved current");
}
