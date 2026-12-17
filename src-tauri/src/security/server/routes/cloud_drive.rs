//! `/secure/cloud-drive/*`：sidecar `knowledge` 的 drive_* 本机传输动作。
//!
//! - `download`：云盘文件下载进对话工作区。路径先经 `resolve_path_with_thread` 解析，再走与
//!   `write_file_bytes` 相同的写入裁决（`FileSecurityGuard::validate_write_target`），通过后才
//!   流式落盘；不经 `file_write_bytes`（不把整份文件读进内存）。最终文件路径（目录 + 服务端
//!   文件名）会再裁决一次。
//! - `upload`：从工作区读文件上传 / 替换云盘文件。
//!
//! 两条路由都由 [`router`] 提供，`build_router` 用一行 `.merge(routes::cloud_drive::router())` 挂上。

use super::super::extractors::resolve_path_with_thread;
use super::super::SecurityState;
use crate::commands::error::SerializableError;
use crate::commands::file_manager::cloud_drive::download::{
    download_object, prepare, result_for, target_path, CloudDriveDownloadResult,
};
use crate::commands::file_manager::cloud_drive::redirect::RedirectPolicy;
use crate::commands::file_manager::cloud_drive::{
    codes, normalize_uuid, session, upload, MAX_DOWNLOAD_BYTES,
};
use crate::security::error::SecurityError;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::Router;
use axum::{extract::State, Json};
use serde::Deserialize;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

/// sidecar `security_proxy/routes.py` 的 `_ROUTE_CLOUD_DRIVE_DOWNLOAD`。
pub(crate) const ROUTE_CLOUD_DRIVE_DOWNLOAD: &str = "/secure/cloud-drive/download";
/// sidecar `drive_write_constants.ROUTE_CLOUD_DRIVE_UPLOAD`。
pub(crate) const ROUTE_CLOUD_DRIVE_UPLOAD: &str = "/secure/cloud-drive/upload";

/// `path` 省略时写到工作区根（相对路径 `.`）。
const WORKSPACE_ROOT_PATH: &str = ".";

/// 网关错误体里放失败详情的字段与其中的宿主错误码字段；与上传同形，对应 sidecar
/// `drive_write_constants.GATEWAY_ERROR_CODE`。
const GATEWAY_ERROR_FIELD: &str = "error";
const GATEWAY_ERROR_CODE_FIELD: &str = "code";

/// 本模块的路由片段（下载 + 上传）。
pub(crate) fn router() -> Router<SecurityState> {
    Router::new()
        .route(ROUTE_CLOUD_DRIVE_DOWNLOAD, post(cloud_drive_download))
        .route(ROUTE_CLOUD_DRIVE_UPLOAD, post(cloud_drive_upload))
}

#[derive(Deserialize)]
pub(crate) struct CloudDriveDownloadRequest {
    pub object_uuid: String,
    /// 工作区内的目标：目录（保留服务端文件名）或文件路径；空表示工作区根目录。
    #[serde(default)]
    pub path: Option<String>,
    pub thread_id: String,
}

fn to_security_error(error: SerializableError) -> SecurityError {
    match error.code.as_str() {
        codes::CLOUD_DRIVE_TOO_LARGE => SecurityError::Validation(error.to_string()),
        _ => SecurityError::SandboxExecution(error.to_string()),
    }
}

/// 下载失败的网关状态与错误体：状态与 `{type, message}` 照旧（见 [`to_security_error`]），另在
/// `error.code` 带上宿主命令错误码，sidecar 按 code 判断改密门禁（Q-91）等，不再解析 message。
fn download_error_parts(error: SerializableError) -> (StatusCode, serde_json::Value) {
    let code = error.code.clone();
    let security = to_security_error(error);
    let mut body = security.error_body();
    if let Some(detail) = body
        .get_mut(GATEWAY_ERROR_FIELD)
        .and_then(serde_json::Value::as_object_mut)
    {
        detail.insert(GATEWAY_ERROR_CODE_FIELD.to_string(), code.into());
    }
    (security.status(), body)
}

fn download_error_response(error: SerializableError) -> Response {
    let (status, body) = download_error_parts(error);
    (status, Json(body)).into_response()
}

async fn validate(
    state: &SecurityState,
    path: &str,
    thread_id: &str,
) -> Result<PathBuf, SecurityError> {
    let guard = state.fs_guard.read().await;
    guard.validate_write_target(path, Some(thread_id))
}

pub(crate) async fn cloud_drive_download(
    State(state): State<SecurityState>,
    Json(req): Json<CloudDriveDownloadRequest>,
) -> Result<Json<CloudDriveDownloadResult>, Response> {
    let uuid = normalize_uuid(&req.object_uuid).ok_or_else(|| {
        SecurityError::Validation("object_uuid: 格式不正确".to_string()).into_response()
    })?;
    let raw = req
        .path
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .unwrap_or(WORKSPACE_ROOT_PATH);
    let path = resolve_path_with_thread(&state, raw, Some(&req.thread_id))
        .await
        .map_err(IntoResponse::into_response)?;
    let dest = validate(&state, &path, &req.thread_id)
        .await
        .map_err(IntoResponse::into_response)?;

    let session = session::open(&state.credential_broker)
        .await
        .map_err(download_error_response)?;
    let remote = prepare(&session, &uuid, MAX_DOWNLOAD_BYTES)
        .await
        .map_err(download_error_response)?;
    let target = target_path(&dest, &remote.name);
    let target = validate(&state, &target.to_string_lossy(), &req.thread_id)
        .await
        .map_err(IntoResponse::into_response)?;
    let cancel = AtomicBool::new(false);
    let policy = RedirectPolicy::from_deployment();
    let received = download_object(
        &session,
        &policy,
        &uuid,
        &target,
        MAX_DOWNLOAD_BYTES,
        &cancel,
        |_| {},
    )
    .await
    .map_err(download_error_response)?;
    Ok(Json(result_for(&target, received)))
}

#[derive(Deserialize)]
pub(crate) struct CloudDriveUploadRequest {
    pub thread_id: String,
    /// 工作区内的本机源文件（相对对话工作区或绝对路径）。
    pub path: String,
    /// `stat` / `upload` / `replace`。
    pub mode: String,
    #[serde(default)]
    pub parent_uuid: Option<String>,
    #[serde(default)]
    pub object_uuid: Option<String>,
}

/// 上传失败的网关响应：`error.code` + 服务端状态 / 信封码，sidecar 据此细分原因。
fn upload_error_response(error: upload::UploadError) -> Response {
    let status = if error.code == codes::CLOUD_DRIVE_UPLOAD_TOO_LARGE {
        StatusCode::PAYLOAD_TOO_LARGE
    } else {
        StatusCode::BAD_GATEWAY
    };
    tracing::warn!(
        code = error.code,
        storage_status = ?error.storage_status,
        "cloud drive upload failed"
    );
    let body = serde_json::json!({
        "success": false,
        "error": {
            "code": error.code,
            "message": error.message,
            "storage_status": error.storage_status,
            "storage_code": error.storage_code,
        }
    });
    (status, Json(body)).into_response()
}

/// `/secure/cloud-drive/upload`：路径解析 → fs_guard 校验（越界 403）→ 必须是普通文件 →
/// 5 GiB 上限（413）→ `stat` 只回大小，其余由宿主读文件上传。字节与令牌不经 sidecar。
pub(crate) async fn cloud_drive_upload(
    State(state): State<SecurityState>,
    Json(req): Json<CloudDriveUploadRequest>,
) -> Response {
    let thread_id = Some(req.thread_id.as_str());
    let effective = match resolve_path_with_thread(&state, &req.path, thread_id).await {
        Ok(path) => path,
        Err(err) => return err.into_response(),
    };
    let resolved = {
        let guard = state.fs_guard.read().await;
        match upload::validate_source(&guard, &effective, &req.thread_id) {
            Ok(path) => path,
            Err(err) => return err.into_response(),
        }
    };
    if req.mode == upload::MODE_STAT {
        return match upload::stat_source(&resolved).await {
            Ok(result) => Json(result).into_response(),
            Err(err) => upload_error_response(err),
        };
    }
    let app = match crate::host::context() {
        Ok(app) => app,
        Err(message) => return upload_error_response(upload::UploadError::failed(message)),
    };
    let app_state = app.state();
    match upload::upload_from_path(
        app_state,
        &resolved,
        &req.mode,
        req.parent_uuid.as_deref(),
        req.object_uuid.as_deref(),
    )
    .await
    {
        Ok(result) => Json(result).into_response(),
        Err(err) => upload_error_response(err),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::credentials::{password_change_report, password_change_required};

    fn error_code(body: &serde_json::Value) -> Option<&str> {
        body.get(GATEWAY_ERROR_FIELD)?
            .get(GATEWAY_ERROR_CODE_FIELD)?
            .as_str()
    }

    #[test]
    fn download_password_change_rejection_carries_the_structured_code() {
        let (status, body) = download_error_parts(password_change_report::command_error());
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(
            error_code(&body),
            Some(password_change_required::HOST_ERROR_CODE)
        );
    }

    #[test]
    fn download_other_failures_keep_status_and_report_their_own_code() {
        let too_large = SerializableError::new(codes::CLOUD_DRIVE_TOO_LARGE, "too large");
        let (status, body) = download_error_parts(too_large);
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(error_code(&body), Some(codes::CLOUD_DRIVE_TOO_LARGE));
        let failed = SerializableError::new(codes::CLOUD_DRIVE_DOWNLOAD_FAILED, "boom");
        let (status, body) = download_error_parts(failed);
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_ne!(
            error_code(&body),
            Some(password_change_required::HOST_ERROR_CODE)
        );
    }
}
