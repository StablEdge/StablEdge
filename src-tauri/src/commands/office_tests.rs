//! 人工保存记版本的测试：作用域、写前 hash 透传，以及与 Agent 版本的跨对话聚合。

use super::*;

const AGENT_THREAD_ID: &str = "thread-agent";
const AGENT_ACTION: &str = "apply_changes";

#[test]
fn manual_save_versions_go_to_manual_scope() {
    let input = manual_version_input("C:/w/deck.pptx", OFFICE_PPTX_TOOL_NAME, None);
    assert_eq!(input.thread_id, OFFICE_MANUAL_THREAD_ID);
    assert_eq!(input.action_name, OFFICE_MANUAL_SAVE_ACTION);
    assert_eq!(input.tool_name, OFFICE_PPTX_TOOL_NAME);
    assert!(input.turn_id.is_none());
    assert!(input.tool_call_id.is_none());
}

#[test]
fn manual_save_records_listed_version() {
    let temp = tempfile::tempdir().expect("tempdir");
    let file = temp.path().join("doc.docx");
    std::fs::write(&file, b"saved").expect("write");
    let path = file.to_string_lossy().to_string();
    let before = hash_before_save(&path);
    assert!(before.is_some());
    let input = manual_version_input(&path, OFFICE_DOCX_TOOL_NAME, before);
    crate::office_version::record_current_version(temp.path(), input).expect("record");
    let all = crate::office_version::list_all_versions(temp.path(), &path).expect("list");
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].thread_id, OFFICE_MANUAL_THREAD_ID);
}

#[test]
fn hash_before_save_is_none_for_missing_file() {
    let temp = tempfile::tempdir().expect("tempdir");
    let missing = temp.path().join("new.pptx");
    assert!(hash_before_save(&missing.to_string_lossy()).is_none());
}

#[test]
fn manual_save_keeps_before_hash_and_lists_with_agent_versions() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let file = temp.path().join("deck.pptx");
    let path = file.to_string_lossy().to_string();
    std::fs::write(&file, b"agent wrote").expect("write");
    let agent = crate::office_version::OfficeVersionRecordInput {
        path: path.clone(),
        thread_id: AGENT_THREAD_ID.to_string(),
        turn_id: None,
        tool_call_id: None,
        tool_name: OFFICE_PPTX_TOOL_NAME.to_string(),
        action_name: AGENT_ACTION.to_string(),
        before_hash: None,
    };
    crate::office_version::record_current_version(&user_root, agent).expect("agent record");

    let before = hash_before_save(&path);
    std::fs::write(&file, b"user saved").expect("save");
    let input = manual_version_input(&path, OFFICE_PPTX_TOOL_NAME, before.clone());
    let manual = crate::office_version::record_current_version(&user_root, input)
        .expect("record")
        .expect("office record");
    assert_eq!(manual.before_hash, before);
    assert_ne!(Some(manual.after_hash.clone()), before);

    let all = crate::office_version::list_all_versions(&user_root, &path).expect("list");
    assert_eq!(all.len(), 2);
    assert!(all
        .iter()
        .any(|v| v.thread_id == OFFICE_MANUAL_THREAD_ID
            && v.action_name == OFFICE_MANUAL_SAVE_ACTION));
    assert!(all.iter().any(|v| v.thread_id == AGENT_THREAD_ID));
}
