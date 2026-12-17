use serde_json::json;

use super::*;

#[test]
fn payload_carries_the_project_or_nothing() {
    assert_eq!(payload("ws-a"), json!({"workspace_id": "ws-a"}));
    // 丢了事件：不带项目，终端把看过的项目都重拉。
    assert_eq!(payload(""), json!({}));
}

#[test]
fn host_payload_project_is_read_and_blank_is_ignored() {
    assert_eq!(workspace_of(&json!({"workspace_id": "ws-a"})), Some("ws-a"));
    assert_eq!(workspace_of(&json!({"workspace_id": ""})), None);
    assert_eq!(workspace_of(&json!({})), None);
}

#[test]
fn changes_in_one_project_merge_within_the_window() {
    let mut pending = Pending::default();
    assert!(pending.push("ws-a", KIND_CHANGED));
    assert!(!pending.push("ws-a", KIND_CHANGED));
    assert!(pending.push("ws-b", KIND_CHANGED));
    assert_eq!(pending.take("ws-a"), Some(vec![KIND_CHANGED]));
    assert!(pending.push("ws-a", KIND_CHANGED));
}

#[test]
fn bridge_event_name_matches_the_host_event() {
    // 宿主事件与桥推送同名，便于对照日志；改名两边一起改。
    assert_eq!(events::FOLDERS_CHANGED, HOST_FOLDERS_CHANGED);
}
