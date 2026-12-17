//! `cloud_drive_download`：前端「下载 / 另存为」。
//!
//! `dest_path` 来自用户在系统「另存为」对话框里的选择（文件路径）；为空时存到系统下载目录
//! （重名自动追加 ` (n)`）。进度复用 `cloud_open_progress` 事件，取消复用 `cloud_open_cancel`。

use super::download::{
    download_object, prepare, result_for, target_path, CloudDriveDownloadResult,
};
use super::redirect::RedirectPolicy;
use super::{codes, session, MAX_DOWNLOAD_BYTES};
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::file_manager::cloud_open::{is_valid_request_id, InFlight};
use crate::state::AppState;
use serde::Serialize;
use std::path::PathBuf;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};

const PROGRESS_EVENT: &str = crate::ipc::constants::events::CLOUD_OPEN_PROGRESS;
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(120);

/// 与 `cloud_open_progress` 的 payload 同形。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    request_id: String,
    received_bytes: u64,
    total_bytes: u64,
}

/// 下载云盘文件到用户选择的位置（或系统下载目录）。
#[tauri::command]
#[specta::specta]
pub async fn cloud_drive_download(
    app: AppHandle,
    state: State<'_, AppState>,
    object_uuid: String,
    request_id: String,
    dest_path: Option<String>,
) -> CommandResult<CloudDriveDownloadResult> {
    const OP: &str = "cloud_drive_download";
    let uuid = super::normalize_uuid(&object_uuid)
        .ok_or_else(|| SerializableError::validation(format!("{OP}.object_uuid: 格式不正确")))?;
    if !is_valid_request_id(&request_id) {
        return Err(SerializableError::validation(format!(
            "{OP}.request_id: 格式不正确"
        )));
    }
    let dest = match dest_path.filter(|p| !p.trim().is_empty()) {
        Some(path) => PathBuf::from(path),
        None => dirs::download_dir().ok_or_else(|| {
            SerializableError::new(codes::CLOUD_DRIVE_DOWNLOAD_FAILED, "no download directory")
        })?,
    };
    if !dest.is_absolute() {
        return Err(SerializableError::validation(format!(
            "{OP}.dest_path: 必须是绝对路径"
        )));
    }
    let (_registered, cancel) = InFlight::register(&request_id);
    let session = session::open(&state.credential_broker).await?;
    let remote = prepare(&session, &uuid, MAX_DOWNLOAD_BYTES).await?;
    let target = target_path(&dest, &remote.name);
    let total_bytes = remote.size_bytes;
    let mut last = Instant::now() - PROGRESS_EMIT_INTERVAL;
    let mut emit = |received: u64, force: bool| {
        if force || last.elapsed() >= PROGRESS_EMIT_INTERVAL {
            let payload = Progress {
                request_id: request_id.clone(),
                received_bytes: received,
                total_bytes,
            };
            let _ = app.emit(PROGRESS_EVENT, payload);
            last = Instant::now();
        }
    };
    emit(0, true);
    let policy = RedirectPolicy::from_deployment();
    let received = download_object(
        &session,
        &policy,
        &uuid,
        &target,
        MAX_DOWNLOAD_BYTES,
        &cancel,
        |n| emit(n, false),
    )
    .await?;
    emit(received, true);
    Ok(result_for(&target, received))
}
