use serde_json::{json, Value};

use super::*;
use crate::commands::error::SerializableError;
use crate::folders_core::codes as core_codes;
use crate::tui_bridge::protocol::reply_line;
use crate::tui_bridge::text::render;

fn error_line(error: BridgeError) -> Value {
    serde_json::from_str(&reply_line(1, &Err(error))).expect("reply json")
}

#[test]
fn capability_method_and_event_literals_are_fixed() {
    // tui `protocol/folders.rs` 逐字照抄；两边各有一条单测钉住。
    assert_eq!(capabilities(), ["folders.manage"]);
    let all = [
        "folders.list",
        "folders.create",
        "folders.update",
        "folders.delete",
        "folders.reorder",
        "conversation.move",
    ];
    for method in all {
        assert!(handles(method), "{method}");
    }
    for method in [
        "folders.listx",
        "folders",
        "conversation.pin",
        "threads.list",
    ] {
        assert!(!handles(method), "{method}");
    }
    assert_eq!(names::events::FOLDERS_CHANGED, "folders_changed");
}

#[test]
fn folder_codes_are_the_core_codes() {
    // 桥照搬 §94 的码，图形版命令、终端看到同一个码。
    assert_eq!(names::codes::NAME_INVALID, core_codes::FOLDER_NAME_INVALID);
    assert_eq!(
        names::codes::LIMIT_EXCEEDED,
        core_codes::FOLDER_LIMIT_EXCEEDED
    );
    assert_eq!(
        names::codes::THREAD_NOT_IN_PROJECT,
        core_codes::FOLDER_THREAD_NOT_IN_PROJECT
    );
    assert_eq!(
        names::codes::REORDER_MISMATCH,
        core_codes::FOLDER_REORDER_MISMATCH
    );
}

#[test]
fn core_errors_map_to_bridge_codes_with_keys() {
    let cases = [
        (
            FolderError::NameInvalid,
            "FOLDER_NAME_INVALID",
            text_keys::NAME_INVALID,
        ),
        (
            FolderError::LimitExceeded,
            "FOLDER_LIMIT_EXCEEDED",
            text_keys::LIMIT,
        ),
        (
            FolderError::NotFound(Missing::Folder),
            codes::NOT_FOUND,
            text_keys::FOLDER_NOT_FOUND,
        ),
        (
            FolderError::NotFound(Missing::Workspace),
            codes::NOT_FOUND,
            text_keys::PROJECT_NOT_FOUND,
        ),
        (
            FolderError::NotFound(Missing::Thread),
            codes::NOT_FOUND,
            super::super::threads_manage::text_keys::THREAD_NOT_FOUND,
        ),
        (
            FolderError::ThreadNotInProject,
            "FOLDER_THREAD_NOT_IN_PROJECT",
            text_keys::NOT_IN_PROJECT,
        ),
        (
            FolderError::ReorderMismatch,
            "FOLDER_REORDER_MISMATCH",
            text_keys::REORDER_MISMATCH,
        ),
        (
            FolderError::Storage("disk".to_owned()),
            codes::STORAGE_FAILED,
            keys::STORAGE_FAILED,
        ),
        (
            FolderError::Scope(SerializableError::new("SCOPE_X", "x")),
            codes::NOT_READY,
            BUSY,
        ),
    ];
    for (error, code, key) in cases {
        let line = error_line(fail_of(error));
        assert_eq!(line["error"]["code"], code);
        assert_eq!(line["error"]["message_key"], key);
    }
    let limit = error_line(fail_of(FolderError::LimitExceeded));
    assert_eq!(limit["error"]["params"]["max"], "30");
    let storage = error_line(fail_of(FolderError::Storage("disk".to_owned())));
    assert_eq!(storage["error"]["params"]["error"], "disk");
}

#[test]
fn bridge_text_keys_render() {
    for key in [
        text_keys::NAME_INVALID,
        text_keys::LIMIT,
        text_keys::FOLDER_NOT_FOUND,
        text_keys::PROJECT_NOT_FOUND,
        text_keys::NOT_IN_PROJECT,
        text_keys::REORDER_MISMATCH,
    ] {
        assert_ne!(render(key, &[("max", "30")]), key);
    }
}

#[test]
fn move_target_needs_an_explicit_folder_or_null() {
    assert_eq!(move_target(&json!({"folder_id": null})).unwrap(), None);
    assert_eq!(
        move_target(&json!({"folder_id": " folder-a "})).unwrap(),
        Some("folder-a".to_owned())
    );
    for params in [json!({}), json!({"folder_id": ""}), json!({"folder_id": 3})] {
        let line = error_line(move_target(&params).unwrap_err());
        assert_eq!(line["error"]["code"], codes::BAD_REQUEST, "{params}");
    }
}

#[test]
fn ordered_ids_must_be_a_string_array() {
    assert_eq!(
        ordered_ids(&json!({"ordered_ids": ["b", "a"]})).unwrap(),
        vec!["b".to_owned(), "a".to_owned()]
    );
    assert!(ordered_ids(&json!({"ordered_ids": []})).unwrap().is_empty());
    for params in [
        json!({}),
        json!({"ordered_ids": "a"}),
        json!({"ordered_ids": ["a", 1]}),
    ] {
        assert!(ordered_ids(&params).is_err(), "{params}");
    }
}

#[test]
fn patch_takes_only_given_fields() {
    let patch = patch_of(&json!({"name": " 周报 ", "pinned": true, "icon": "bug"})).unwrap();
    assert_eq!(patch.name.as_deref(), Some(" 周报 "));
    assert_eq!(patch.pinned, Some(true));
    assert_eq!(patch.icon.as_deref(), Some("bug"));
    assert_eq!(patch.color, None);
    let empty = patch_of(&json!({})).unwrap();
    assert!(empty.name.is_none() && empty.pinned.is_none() && empty.icon.is_none());
    // 空名交给 core 判（`FOLDER_NAME_INVALID`），不在桥上当缺参数。
    assert_eq!(
        patch_of(&json!({"name": ""})).unwrap().name.as_deref(),
        Some("")
    );
    assert!(patch_of(&json!({"pinned": "yes"})).is_err());
    assert!(patch_of(&json!({"name": 1})).is_err());
}

#[test]
fn create_name_may_be_blank_but_must_be_given() {
    assert_eq!(name_param(&json!({"name": "  "})).unwrap(), "  ");
    let line = error_line(name_param(&json!({})).unwrap_err());
    assert_eq!(line["error"]["code"], codes::BAD_REQUEST);
}
