//! `kb.upload` 的收件箱校验、上传失败映射与写接口的前置校验（纯函数，不经 AppState）。

use super::super::api_write::{assert_document_content, assert_document_name};
use super::super::codes::{
    ACK_CONFLICT, ACK_DESKTOP_UNAVAILABLE, ACK_FORBIDDEN, ACK_INTERNAL, ACK_TOO_LARGE,
    MSG_BAD_ATTACHMENT, MSG_UNREACHABLE,
};
use super::super::constants::{DOCUMENT_CONTENT_MAX_CHARS, DOCUMENT_NAME_MAX_CHARS};
use super::super::error::KbErrorKind;
use super::super::inbox::{inbox_root, inbox_source, received_path, upload_error, uploaded_item};
use crate::commands::file_manager::cloud_drive::codes::{
    CLOUD_DRIVE_UPLOAD_FAILED, CLOUD_DRIVE_UPLOAD_REJECTED, CLOUD_DRIVE_UPLOAD_TOO_LARGE,
};
use crate::commands::file_manager::cloud_drive::upload::{CloudDriveUploadResult, UploadError};
use crate::credentials::password_change_required::{HOST_ERROR_CODE, HOST_ERROR_MESSAGE};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const SERVER_MESSAGE: &str = "server says no";
const EMOJI: &str = "\u{1F600}";

#[test]
fn received_file_needs_string_path_and_name() {
    let good = json!({"file_id": "f1", "name": "a.txt", "path": "/inbox/f1/a.txt"});
    assert_eq!(
        received_path(Some(&good)),
        Some(PathBuf::from("/inbox/f1/a.txt"))
    );
    let bad = [
        json!("a.txt"),
        json!({"path": "/inbox/f1/a.txt"}),
        json!({"name": "a.txt", "path": 1}),
        Value::Null,
    ];
    for file in bad {
        assert_eq!(received_path(Some(&file)), None, "{file}");
    }
    assert_eq!(received_path(None), None);
}

#[tokio::test]
async fn only_regular_files_two_levels_under_the_inbox_pass() {
    let dir = tempfile::tempdir().unwrap();
    let root = inbox_root(dir.path());
    let file = root.join("f1").join("a.txt");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, b"x").unwrap();
    assert_eq!(inbox_source(&file, &root).await.unwrap(), file);

    let direct = root.join("b.txt");
    std::fs::write(&direct, b"x").unwrap();
    let folder = root.join("f2").join("dir");
    std::fs::create_dir_all(&folder).unwrap();
    let outside = dir.path().join("other").join("f1").join("a.txt");
    let rejected = [
        direct,
        folder,
        outside,
        root.join("f1").join("sub").join("a.txt"),
        root.join("..").join("a.txt"),
    ];
    for path in rejected {
        let error = inbox_source(&path, &root).await.unwrap_err();
        assert_eq!(error.kind, KbErrorKind::BadRequest, "{}", path.display());
        assert_eq!(error.message.as_deref(), Some(MSG_BAD_ATTACHMENT));
    }
    let relative = Path::new("mobile/inbox/f1/a.txt");
    let error = inbox_source(relative, Path::new("mobile/inbox"))
        .await
        .unwrap_err();
    assert_eq!(error.kind, KbErrorKind::BadRequest);

    let missing = root.join("f3").join("gone.txt");
    let error = inbox_source(&missing, &root).await.unwrap_err();
    assert_eq!(error.kind, KbErrorKind::NotFound);
}

fn upload(code: &'static str, status: Option<u16>, storage_code: Option<i64>) -> UploadError {
    UploadError {
        code,
        message: SERVER_MESSAGE.to_string(),
        storage_status: status,
        storage_code,
    }
}

#[test]
fn upload_errors_map_onto_the_kb_ack_codes() {
    let ack = |error| upload_error(error).to_ack();
    let gate = ack(upload(HOST_ERROR_CODE, Some(403), None));
    assert_eq!(gate.code, ACK_FORBIDDEN);
    assert_eq!(gate.message.as_deref(), Some(HOST_ERROR_MESSAGE));
    assert_eq!(
        ack(upload(CLOUD_DRIVE_UPLOAD_TOO_LARGE, None, None)).code,
        ACK_TOO_LARGE
    );
    let conflict = ack(upload(CLOUD_DRIVE_UPLOAD_REJECTED, Some(409), Some(409)));
    assert_eq!(conflict.code, ACK_CONFLICT);
    assert_eq!(conflict.message.as_deref(), Some(SERVER_MESSAGE));
    let real_name = ack(upload(CLOUD_DRIVE_UPLOAD_REJECTED, Some(403), Some(4501)));
    assert_eq!(real_name.code, ACK_FORBIDDEN);
    let not_envelope = ack(upload(CLOUD_DRIVE_UPLOAD_REJECTED, Some(500), None));
    assert_eq!(not_envelope.code, ACK_INTERNAL);
    assert_eq!(not_envelope.message.as_deref(), Some("HTTP 500"));
    // 本地失败的 message 可能带路径，不下发。
    let local = ack(upload(CLOUD_DRIVE_UPLOAD_FAILED, None, None));
    assert_eq!(local.code, ACK_DESKTOP_UNAVAILABLE);
    assert_eq!(local.message.as_deref(), Some(MSG_UNREACHABLE));
}

fn uploaded(object: Option<Value>) -> CloudDriveUploadResult {
    CloudDriveUploadResult {
        path: String::new(),
        file_name: "a.txt".to_string(),
        size_bytes: 1,
        object,
        deduplicated: false,
    }
}

#[test]
fn upload_result_without_an_object_did_not_complete() {
    let error = uploaded_item(uploaded(None)).unwrap_err().to_ack();
    assert_eq!(error.code, ACK_INTERNAL);
    assert_eq!(error.message.as_deref(), Some("upload did not complete"));
    let row = json!({"uuid": "u1", "name": "a.txt", "object_kind": "file", "size_bytes": 1});
    let item = uploaded_item(uploaded(Some(row))).unwrap();
    assert_eq!(item.uuid, "u1");
    assert!(!item.is_dir && !item.can_write && !item.can_delete);
}

#[test]
fn document_name_counts_utf16_units_after_trim() {
    assert!(assert_document_name(" \u{3000}\n").is_err());
    assert!(assert_document_name(&"a".repeat(DOCUMENT_NAME_MAX_CHARS)).is_ok());
    let surrogates = EMOJI.repeat(DOCUMENT_NAME_MAX_CHARS / 2 + 1);
    assert!(assert_document_name(&surrogates).is_err());
}

#[test]
fn document_content_rechecks_by_code_point_only_when_units_overflow() {
    assert!(assert_document_content(&"a".repeat(DOCUMENT_CONTENT_MAX_CHARS)).is_ok());
    let over = assert_document_content(&"a".repeat(DOCUMENT_CONTENT_MAX_CHARS + 1)).unwrap_err();
    assert_eq!(
        over.message.as_deref(),
        Some("content_md must be at most 1000000 characters")
    );
    // 500001 个表情是 1000002 个码元，但只有 500001 个码点：后端收。
    let emoji = EMOJI.repeat(DOCUMENT_CONTENT_MAX_CHARS / 2 + 1);
    assert!(assert_document_content(&emoji).is_ok());
}
