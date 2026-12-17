//! 手机分组帧的回执口径（与原先前端 bridgeOrganize.ts 一致）：core 的失败换成手机已认识的码。
use super::*;
use crate::commands::error::SerializableError;

#[test]
fn only_folder_frames_and_conversation_move_are_taken() {
    for kind in [
        "conversation.move",
        "folder.create",
        "folder.rename",
        "folder.pin",
        "folder.delete",
    ] {
        assert!(handles(kind), "{kind}");
    }
    for kind in [
        "conversation.pin",
        "conversation.rename",
        "project.pin",
        "kb.folder.create",
        "message.send",
        "sync",
    ] {
        assert!(!handles(kind), "{kind}");
    }
}

#[test]
fn empty_name_and_full_project_are_bad_requests() {
    let empty = fail_of(FolderError::NameInvalid);
    assert_eq!(empty.code, code::BAD_REQUEST);
    assert_eq!(empty.message, msg::NAME_EMPTY);
    let full = fail_of(FolderError::LimitExceeded);
    assert_eq!(full.code, code::BAD_REQUEST);
    assert!(full
        .message
        .contains(&MAX_FOLDERS_PER_WORKSPACE.to_string()));
}

#[test]
fn global_threads_are_refused_with_not_in_project() {
    let fail = fail_of(FolderError::ThreadNotInProject);
    assert_eq!(fail.code, code::BAD_REQUEST);
    assert_eq!(fail.message, msg::NOT_IN_PROJECT);
}

#[test]
fn missing_things_are_not_found() {
    for missing in [Missing::Folder, Missing::Workspace, Missing::Thread] {
        assert_eq!(
            fail_of(FolderError::NotFound(missing)).code,
            code::NOT_FOUND
        );
    }
    let folder = fail_of(FolderError::NotFound(Missing::Folder));
    assert_eq!(folder.message, msg::FOLDER_NOT_FOUND);
}

#[test]
fn scope_and_storage_failures_keep_details_out_of_the_wire_code() {
    let scope = fail_of(FolderError::Scope(SerializableError::new(
        "ACCOUNT_SCOPE_STALE",
        "account changed",
    )));
    assert_eq!(scope.code, code::REJECTED);
    assert_eq!(scope.internal, Some(internal::SCOPE_REJECTED));
    let storage = fail_of(FolderError::Storage("disk I/O error".into()));
    assert_eq!(storage.code, code::INTERNAL);
    assert_eq!(storage.message, msg::SAVE_FAILED);
    let not_ready = fail_of(FolderError::NotReady("starting".into()));
    assert_eq!(not_ready.code, code::DESKTOP_UNAVAILABLE);
}

#[test]
fn optional_fields_ignore_non_strings() {
    let body = json!({ "icon": "star", "color": 3 });
    assert_eq!(optional_str(&body, field::ICON).as_deref(), Some("star"));
    assert_eq!(optional_str(&body, field::COLOR), None);
    assert_eq!(optional_str(&body, field::NAME), None);
}
