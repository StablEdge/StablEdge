//! `kb.upload`：把手机传到收件箱的文件上传到云盘，复用 `cloud_drive::upload::upload_from_path`
//! （字节与令牌只在宿主里，≤ 8 MiB 单次、更大的分片续传）。
//!
//! 比前端严：前端直接读 `file.path`，这里先确认它就是收件箱里的一个普通文件
//! （`<inbox>/<file_id>/<文件名>`：绝对路径、不含 `.` / `..`、深度正好两层、不是符号链接），
//! 防止 body 里被塞进别的本机路径。

use super::codes::{msg_http_status, MSG_BAD_ATTACHMENT, MSG_UPLOAD_INCOMPLETE};
use super::error::{KbError, KbErrorKind};
use super::read_types::{list_item, KbListItem};
use super::wire::StorageObject;
use crate::commands::file_manager::cloud_drive::codes::CLOUD_DRIVE_UPLOAD_TOO_LARGE;
use crate::commands::file_manager::cloud_drive::upload::{
    upload_from_path, CloudDriveUploadResult, UploadError, MODE_UPLOAD,
};
use crate::credentials::password_change_required::{HOST_ERROR_CODE, HOST_ERROR_MESSAGE};
use serde_json::Value;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

/// 收件箱字段名（`mobile/upload.rs` 的 `Received`）。
const FILE_PATH_FIELD: &str = "path";
const FILE_NAME_FIELD: &str = "name";

fn internal(message: Option<&str>) -> KbError {
    KbError::new(KbErrorKind::Internal, message.map(str::to_string))
}

/// 前端 `isReceived`：是对象，且 `path`、`name` 都是字符串；返回 `path`。
pub(crate) fn received_path(file: Option<&Value>) -> Option<PathBuf> {
    let file = file?.as_object()?;
    file.get(FILE_NAME_FIELD)?.as_str()?;
    let path = file.get(FILE_PATH_FIELD)?.as_str()?;
    Some(PathBuf::from(path))
}

/// 收件箱根目录：与手机上传落盘同一个（`mobile/upload.rs::inbox_dir`）。
pub(crate) fn inbox_root(user_root: &Path) -> PathBuf {
    crate::mobile::inbox_dir(user_root)
}

/// `path` 必须是 `inbox_root` 下 `<file_id>/<文件名>` 的普通文件。
pub(crate) async fn inbox_source(path: &Path, inbox_root: &Path) -> Result<PathBuf, KbError> {
    let plain = path
        .components()
        .all(|part| !matches!(part, Component::CurDir | Component::ParentDir));
    let in_inbox = path.parent().and_then(Path::parent) == Some(inbox_root);
    if !path.is_absolute() || !plain || !in_inbox {
        return Err(KbError::bad_request(MSG_BAD_ATTACHMENT));
    }
    match tokio::fs::symlink_metadata(path).await {
        Ok(meta) if meta.is_file() => Ok(path.to_path_buf()),
        Ok(_) => Err(KbError::bad_request(MSG_BAD_ATTACHMENT)),
        Err(error) if error.kind() == ErrorKind::NotFound => {
            Err(KbError::new(KbErrorKind::NotFound, None))
        }
        Err(error) => {
            tracing::warn!(kind = ?error.kind(), "kb upload: inbox file unreadable");
            Err(internal(None))
        }
    }
}

/// `UploadError` → §76。message 只在来自服务端信封时下发（本地失败的 message 可能带路径）。
pub(crate) fn upload_error(error: UploadError) -> KbError {
    tracing::warn!(
        code = error.code,
        status = error.storage_status,
        storage_code = error.storage_code,
        "kb upload: cloud drive upload failed"
    );
    if error.code == HOST_ERROR_CODE {
        return KbError::new(KbErrorKind::Forbidden, Some(HOST_ERROR_MESSAGE.to_string()));
    }
    if error.code == CLOUD_DRIVE_UPLOAD_TOO_LARGE {
        return KbError::new(KbErrorKind::TooLarge, Some(error.message));
    }
    match (error.storage_status, error.storage_code) {
        (Some(status), Some(code)) => KbError::classify(status, code, error.message),
        // 有响应但不是信封：同 HTTP 通道的非 JSON 响应。
        (Some(status), None) => {
            let mut failed =
                KbError::new(KbErrorKind::InvalidResponse, Some(msg_http_status(status)));
            failed.status = status;
            failed
        }
        (None, _) => KbError::unreachable(),
    }
}

/// 上传结果里的对象行；没有对象（或解析不了）→ `internal`「upload did not complete」。
pub(crate) fn uploaded_item(result: CloudDriveUploadResult) -> Result<KbListItem, KbError> {
    result
        .object
        .and_then(|object| serde_json::from_value::<StorageObject>(object).ok())
        .map(list_item)
        .ok_or_else(|| internal(Some(MSG_UPLOAD_INCOMPLETE)))
}

/// 上传到 `parent_uuid`。凭据走 `cloud_drive` 自己的会话（broker 租约），401 不续期。
pub(crate) async fn upload_received(
    parent_uuid: &str,
    source: &Path,
) -> Result<KbListItem, KbError> {
    let Some(state) = crate::host::try_app_state() else {
        tracing::warn!("kb upload: app state not ready");
        return Err(internal(None));
    };
    let source = inbox_source(source, &inbox_root(&state.user_root())).await?;
    let result = upload_from_path(state, &source, MODE_UPLOAD, Some(parent_uuid), None)
        .await
        .map_err(upload_error)?;
    uploaded_item(result)
}
