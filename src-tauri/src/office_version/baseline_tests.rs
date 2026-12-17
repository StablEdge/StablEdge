//! 写前基线（`pre_write`）与裁剪保留基线的测试。

use super::constants::{
    DEFAULT_MAX_OFFICE_VERSIONS, MANUAL_SAVE_THREAD_ID, PRE_RESTORE_ACTION_NAME,
    PRE_WRITE_ACTION_NAME,
};
use super::{
    list_all_versions, list_versions, record_current_version, record_pre_write_baseline,
    restore_version, OfficeVersionRecordInput,
};
use std::path::Path;

const THREAD_ID: &str = "thread-baseline";
const TOOL_NAME: &str = "office_docx";
const WRITE_ACTION: &str = "apply_changes";

/// 模拟一次 Agent 写：先按需记基线，再写入并记写后版本（与 office_worker 的顺序一致）。
fn agent_write(user_root: &Path, file: &Path, content: &[u8]) {
    record_pre_write_baseline(user_root, THREAD_ID, file, TOOL_NAME).expect("baseline");
    std::fs::write(file, content).expect("agent write");
    record_current_version(
        user_root,
        OfficeVersionRecordInput {
            path: file.to_string_lossy().to_string(),
            thread_id: THREAD_ID.to_string(),
            turn_id: None,
            tool_call_id: None,
            tool_name: TOOL_NAME.to_string(),
            action_name: WRITE_ACTION.to_string(),
            before_hash: None,
        },
    )
    .expect("record")
    .expect("office record");
}

fn baselines(user_root: &Path, path: &str) -> Vec<super::OfficeVersionRecord> {
    list_versions(user_root, THREAD_ID, path)
        .expect("list")
        .into_iter()
        .filter(|v| v.action_name == PRE_WRITE_ACTION_NAME)
        .collect()
}

#[test]
fn first_write_records_baseline_with_original_content() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let file = temp.path().join("report.docx");
    let path = file.to_string_lossy().to_string();
    std::fs::write(&file, b"original").expect("write");

    agent_write(&user_root, &file, b"agent v1");

    let base = baselines(&user_root, &path);
    assert_eq!(base.len(), 1);
    assert_eq!(base[0].tool_name, TOOL_NAME);
    let all = list_all_versions(&user_root, &path).expect("list all");
    assert!(all.iter().any(|v| v.action_name == PRE_WRITE_ACTION_NAME));

    // 从基线恢复：回到 Agent 改之前，且恢复前先记 pre_restore。
    let restored = restore_version(&user_root, THREAD_ID, &path, &base[0].version_id).expect("r");
    assert!(restored.restored);
    assert_eq!(std::fs::read(&file).expect("read"), b"original");
    let pre_id = restored.pre_restore_version_id.expect("pre-restore");
    let versions = list_versions(&user_root, THREAD_ID, &path).expect("list");
    let pre = versions
        .iter()
        .find(|v| v.version_id == pre_id)
        .expect("pre");
    assert_eq!(pre.action_name, PRE_RESTORE_ACTION_NAME);
}

#[test]
fn second_write_does_not_record_another_baseline() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let file = temp.path().join("deck.pptx");
    let path = file.to_string_lossy().to_string();
    std::fs::write(&file, b"original").expect("write");

    agent_write(&user_root, &file, b"agent v1");
    agent_write(&user_root, &file, b"agent v2");

    assert_eq!(baselines(&user_root, &path).len(), 1);
    assert_eq!(
        list_versions(&user_root, THREAD_ID, &path)
            .expect("l")
            .len(),
        3
    );
}

#[test]
fn user_edit_between_writes_records_new_baseline() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let file = temp.path().join("book.xlsx");
    let path = file.to_string_lossy().to_string();
    std::fs::write(&file, b"original").expect("write");

    agent_write(&user_root, &file, b"agent v1");
    std::fs::write(&file, b"user edited").expect("user edit");
    agent_write(&user_root, &file, b"agent v2");

    let base = baselines(&user_root, &path);
    assert_eq!(base.len(), 2);
    let hashes: Vec<&str> = base.iter().map(|v| v.after_hash.as_str()).collect();
    assert_ne!(hashes[0], hashes[1]);
}

#[test]
fn new_file_and_manual_scope_do_not_record_baseline() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let missing = temp.path().join("new.docx");
    let none = record_pre_write_baseline(&user_root, THREAD_ID, &missing, TOOL_NAME).expect("ok");
    assert!(none.is_none());

    let file = temp.path().join("manual.docx");
    std::fs::write(&file, b"content").expect("write");
    let manual =
        record_pre_write_baseline(&user_root, MANUAL_SAVE_THREAD_ID, &file, TOOL_NAME).expect("ok");
    assert!(manual.is_none());
    assert!(list_all_versions(&user_root, &file.to_string_lossy())
        .expect("list")
        .is_empty());
}

#[test]
fn baseline_failure_is_reported() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("blocker");
    std::fs::write(&user_root, b"not a dir").expect("blocker");
    let file = temp.path().join("doc.docx");
    std::fs::write(&file, b"content").expect("write");
    assert!(record_pre_write_baseline(&user_root, THREAD_ID, &file, TOOL_NAME).is_err());
}

#[test]
fn pruning_keeps_earliest_baseline_until_a_newer_one_exists() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let file = temp.path().join("deck.pptx");
    let path = file.to_string_lossy().to_string();
    std::fs::write(&file, b"original").expect("write");

    agent_write(&user_root, &file, b"agent v0");
    let first = baselines(&user_root, &path)[0].version_id.clone();
    for index in 1..=DEFAULT_MAX_OFFICE_VERSIONS {
        agent_write(&user_root, &file, format!("agent v{index}").as_bytes());
    }
    let versions = list_versions(&user_root, THREAD_ID, &path).expect("list");
    assert_eq!(versions.len(), DEFAULT_MAX_OFFICE_VERSIONS);
    assert!(versions.iter().any(|v| v.version_id == first));

    // 用户手改后再写：出现更新的基线，最早那份可以按新旧正常裁掉。
    std::fs::write(&file, b"user edited").expect("user edit");
    agent_write(&user_root, &file, b"agent after edit");
    for index in 0..DEFAULT_MAX_OFFICE_VERSIONS {
        agent_write(&user_root, &file, format!("agent late {index}").as_bytes());
    }
    let base = baselines(&user_root, &path);
    assert_eq!(base.len(), 1);
    assert_ne!(base[0].version_id, first);
    assert_eq!(
        list_versions(&user_root, THREAD_ID, &path)
            .expect("l")
            .len(),
        DEFAULT_MAX_OFFICE_VERSIONS
    );
}
