//! 本机文件上传到云盘（Storage API §5.4）与替换云盘文件内容（§5.12）。
//!
//! 两个入口共用 [`upload_from_path`]：
//! - [`cloud_drive_upload`]：前端命令，路径来自用户在系统对话框里的选择，不经 fs_guard；
//! - Security Gateway `/secure/cloud-drive/upload`（sidecar `knowledge(action="drive_upload" |
//!   "drive_replace")`）：路径先由 [`validate_source`] 按对话工作区校验。字节与令牌都只在宿主里，
//!   不经 sidecar。
//!
//! ≤ 8 MiB 单次上传；更大的文件按 8 MiB 分片续传（见 [`transfer`]），单文件上限 5 GiB。

#[cfg(test)]
mod tests;
mod transfer;

use super::codes;
#[cfg(feature = "gui")]
use crate::commands::error::CommandResult;
use crate::commands::error::SerializableError;
use crate::commands::file_manager::cloud_open::fetch::open_session;
use crate::credentials::password_change_report;
use crate::credentials::password_change_required::{HOST_ERROR_CODE, HOST_ERROR_MESSAGE};
use crate::security::error::SecurityError;
use crate::security::fs_guard::FileSecurityGuard;
use crate::state::AppState;
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
#[cfg(feature = "gui")]
use tauri::State;

/// 分片大小：服务端固定 8 MiB，`total_parts` 必须等于 `ceil(total_size / 8MiB)`。
pub(crate) const UPLOAD_CHUNK_BYTES: u64 = 8 * 1024 * 1024;
/// 云盘单文件上限 5 GiB；超过时不发起上传。
pub(crate) const MAX_UPLOAD_BYTES: u64 = 5 * 1024 * 1024 * 1024;
/// 网关请求的 `mode`：只取本机大小（确认卡片用）/ 上传 / 替换。与 sidecar
/// `drive_write_constants.UPLOAD_MODE_*` 一致。
pub(crate) const MODE_STAT: &str = "stat";
pub(crate) const MODE_UPLOAD: &str = "upload";
pub(crate) const MODE_REPLACE: &str = "replace";
/// 云盘对象 UUID 只含字母数字与连字符；拼进 URL 前校验，防止路径注入。
const MAX_OBJECT_UUID_LEN: usize = 64;

/// 上传 / 替换 / 取大小的结果（命令与网关路由共用）。
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CloudDriveUploadResult {
    /// 本机源文件路径。
    pub path: String,
    /// 本机文件名（上传后的云盘名以 `object.name` 为准）。
    pub file_name: String,
    pub size_bytes: u64,
    /// 服务端对象行；`stat` 时为空。
    pub object: Option<Value>,
    /// 命中同 owner 同 SHA-256 的已有 Blob（不重复占用容量）。
    pub deduplicated: bool,
}

/// 上传失败：除本地错误码外带上服务端 HTTP 状态与信封 `code`，供 sidecar 细分原因。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct UploadError {
    pub code: &'static str,
    pub message: String,
    pub storage_status: Option<u16>,
    pub storage_code: Option<i64>,
}

impl UploadError {
    pub(crate) fn failed(message: impl Into<String>) -> Self {
        Self::with_code(codes::CLOUD_DRIVE_UPLOAD_FAILED, message)
    }

    fn with_code(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            storage_status: None,
            storage_code: None,
        }
    }

    /// UB 以 403 + 4223 拒绝（Q-91 强制改密）：报宿主统一 code，保留 HTTP 状态。
    pub(crate) fn password_change_required(status: u16) -> Self {
        Self {
            storage_status: Some(status),
            ..Self::with_code(HOST_ERROR_CODE, HOST_ERROR_MESSAGE)
        }
    }

    pub(crate) fn rejected(status: u16, storage_code: Option<i64>, message: String) -> Self {
        Self {
            code: codes::CLOUD_DRIVE_UPLOAD_REJECTED,
            message,
            storage_status: Some(status),
            storage_code,
        }
    }
}

impl From<UploadError> for SerializableError {
    fn from(error: UploadError) -> Self {
        if error.code == codes::CLOUD_DRIVE_UPLOAD_FAILED {
            SerializableError::retryable(error.code, error.message)
        } else {
            SerializableError::new(error.code, error.message)
        }
    }
}

pub(crate) fn check_size(size: u64) -> Result<(), UploadError> {
    if size > MAX_UPLOAD_BYTES {
        return Err(UploadError::with_code(
            codes::CLOUD_DRIVE_UPLOAD_TOO_LARGE,
            format!("file exceeds {MAX_UPLOAD_BYTES} bytes"),
        ));
    }
    Ok(())
}

pub(crate) fn is_valid_object_uuid(uuid: &str) -> bool {
    !uuid.is_empty()
        && uuid.len() <= MAX_OBJECT_UUID_LEN
        && uuid.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// 网关的源文件校验：先过 fs_guard（越界、私有目录一律 `PathTraversal` → 403），再要求是已存在
/// 的普通文件。用通用通道校验（不放行 terminal 日志子树）：终端日志不该被上传到云盘。
pub(crate) fn validate_source(
    guard: &FileSecurityGuard,
    effective_path: &str,
    thread_id: &str,
) -> Result<PathBuf, SecurityError> {
    let resolved = guard.validate_path_for_thread(effective_path, Some(thread_id))?;
    if !resolved.exists() {
        return Err(SecurityError::PathNotFound(effective_path.to_string()));
    }
    if !resolved.is_file() {
        return Err(SecurityError::Validation(
            "only regular files can be uploaded to the cloud drive".to_string(),
        ));
    }
    Ok(resolved)
}

/// 只取本机文件名与大小（确认卡片用），不发请求；超过 5 GiB 同样拒绝。
pub(crate) async fn stat_source(path: &Path) -> Result<CloudDriveUploadResult, UploadError> {
    let size = transfer::source_size(path).await?;
    Ok(CloudDriveUploadResult {
        path: path.to_string_lossy().to_string(),
        file_name: transfer::local_name(path),
        size_bytes: size,
        object: None,
        deduplicated: false,
    })
}

/// 按 `mode` 取大小 / 上传到 `parent_uuid` / 替换 `object_uuid`。`resolved` 由调用方校验过。
pub(crate) async fn upload_from_path(
    state: &AppState,
    resolved: &Path,
    mode: &str,
    parent_uuid: Option<&str>,
    object_uuid: Option<&str>,
) -> Result<CloudDriveUploadResult, UploadError> {
    match (mode, object_uuid) {
        (MODE_STAT, _) => return stat_source(resolved).await,
        (MODE_UPLOAD, _) => {}
        (MODE_REPLACE, Some(uuid)) if is_valid_object_uuid(uuid) => {}
        _ => {
            return Err(UploadError::failed(format!(
                "unsupported upload mode {mode}"
            )))
        }
    }
    stat_source(resolved).await?;
    let session = open_session(state).await.map_err(|e| {
        if password_change_report::is_command_rejection(&e) {
            return UploadError::with_code(HOST_ERROR_CODE, e.message);
        }
        UploadError::failed(e.message)
    })?;
    match object_uuid {
        Some(uuid) if mode == MODE_REPLACE => {
            transfer::replace_file(&session, resolved, uuid).await
        }
        _ => transfer::upload_file(&session, resolved, parent_uuid, UPLOAD_CHUNK_BYTES).await,
    }
}

/// 前端「上传到云盘 / 替换内容」：`object_uuid` 有值时替换该文件，否则上传到 `parent_uuid`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn cloud_drive_upload(
    state: State<'_, AppState>,
    path: String,
    parent_uuid: Option<String>,
    object_uuid: Option<String>,
) -> CommandResult<CloudDriveUploadResult> {
    let source = PathBuf::from(&path);
    if !source.is_file() {
        return Err(SerializableError::validation(
            "only regular files can be uploaded",
        ));
    }
    let mode = if object_uuid.is_some() {
        MODE_REPLACE
    } else {
        MODE_UPLOAD
    };
    upload_from_path(
        state.inner(),
        &source,
        mode,
        parent_uuid.as_deref(),
        object_uuid.as_deref(),
    )
    .await
    .map_err(SerializableError::from)
}
