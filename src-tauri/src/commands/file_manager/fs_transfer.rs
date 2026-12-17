//! 联调组成员之间的流式文件传输命令与进度事件。

use super::fs_dispatch::remote_profile_for;
use super::fs_transfer_io::{
    copy_file, create_directory, endpoint_for, endpoint_for_source, endpoint_join, metadata,
    path_is_within, scan_source, source_name, unique_destination, Endpoint,
};
use crate::commands::error::{CommandResult, SerializableError};
use crate::security::server::routes::project_instructions::remote_index_cache::{
    invalidate_remote_index_after_fs_change, RemoteFsChange,
};
use crate::state::AppState;
use serde::Serialize;
use std::collections::HashSet;
use std::time::{Duration, Instant};
#[cfg(feature = "gui")]
use tauri::{AppHandle, Emitter, State};
#[cfg(feature = "gui")]
use tauri_plugin_dialog::DialogExt;

const OP: &str = "fs_transfer_paths";
const PROGRESS_EVENT: &str = crate::ipc::constants::events::FILE_TRANSFER_PROGRESS;
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(80);

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct FileTransferProgress {
    pub transfer_id: String,
    /// `scanning` / `transferring` / `completed`
    pub phase: String,
    pub total_bytes: u64,
    pub transferred_bytes: u64,
    pub total_files: u64,
    pub transferred_files: u64,
    pub current_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct FileTransferResult {
    pub transfer_id: String,
    pub final_paths: Vec<String>,
    pub total_bytes: u64,
    pub total_files: u64,
}

pub(super) struct ProgressTracker {
    app: AppHandle,
    payload: FileTransferProgress,
    last_emit: Instant,
}

impl ProgressTracker {
    fn new(app: AppHandle, transfer_id: String) -> Self {
        Self {
            app,
            payload: FileTransferProgress {
                transfer_id,
                phase: "scanning".to_string(),
                total_bytes: 0,
                transferred_bytes: 0,
                total_files: 0,
                transferred_files: 0,
                current_path: None,
            },
            last_emit: Instant::now() - PROGRESS_EMIT_INTERVAL,
        }
    }

    fn emit(&mut self, force: bool) {
        if force || self.last_emit.elapsed() >= PROGRESS_EMIT_INTERVAL {
            let _ = self.app.emit(PROGRESS_EVENT, self.payload.clone());
            self.last_emit = Instant::now();
        }
    }

    pub(super) fn add_bytes(&mut self, bytes: u64) {
        self.payload.transferred_bytes = self.payload.transferred_bytes.saturating_add(bytes);
        self.emit(false);
    }
}

/// 把一批文件/目录复制到另一个联调成员目录，并持续发送字节进度。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn fs_transfer_paths(
    app: AppHandle,
    state: State<'_, AppState>,
    transfer_id: String,
    sources: Vec<String>,
    dest_dir: String,
) -> CommandResult<FileTransferResult> {
    if transfer_id.trim().is_empty() || sources.is_empty() {
        return Err(SerializableError::validation(format!(
            "{OP}: transfer_id 和 sources 不能为空"
        )));
    }

    let (destination_endpoint, destination_dir) = endpoint_for(&state, &dest_dir).await?;
    let remote_profile = match &destination_endpoint {
        Endpoint::Remote { profile_id, .. } => Some(profile_id.clone()),
        Endpoint::Local => None,
    };
    let invalidate_dir = destination_dir.clone();
    let result = run_transfer(
        app,
        &state,
        transfer_id,
        sources,
        destination_endpoint,
        destination_dir,
    )
    .await;
    // 传入远端的目录树可能带规则文件；中途失败也可能已部分落盘，成败都失效。
    if let Some(profile_id) = remote_profile {
        invalidate_remote_index_after_fs_change(
            &profile_id,
            &invalidate_dir,
            RemoteFsChange::TreeChange,
        );
    }
    result
}

/// 把 SSH 远程工作区里的文件/目录下载到本机。
///
/// 本机目标目录由宿主弹原生选择框取得，不接受前端传入的本地路径：远程项目的
/// 本地白名单为空，下载目标只能来自用户在对话框里的亲手选择。用户取消返回 `None`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn fs_download_remote(
    app: AppHandle,
    state: State<'_, AppState>,
    transfer_id: String,
    sources: Vec<String>,
) -> CommandResult<Option<FileTransferResult>> {
    const DOWNLOAD_OP: &str = "fs_download_remote";
    if transfer_id.trim().is_empty() || sources.is_empty() {
        return Err(SerializableError::validation(format!(
            "{DOWNLOAD_OP}: transfer_id 和 sources 不能为空"
        )));
    }
    for source in &sources {
        if remote_profile_for(&state, source).await.is_none() {
            return Err(SerializableError::validation(format!(
                "{DOWNLOAD_OP}: 只能下载远程工作区内的路径: {source}"
            )));
        }
    }

    let dialog_app = app.clone();
    let picked =
        crate::runtime::spawn_blocking(move || dialog_app.dialog().file().blocking_pick_folder())
            .await
            .map_err(|e| {
                SerializableError::validation(format!("{DOWNLOAD_OP}: 选择目录失败: {e}"))
            })?;
    let Some(picked) = picked else {
        return Ok(None);
    };
    let local_dir = picked
        .into_path()
        .map_err(|e| SerializableError::validation(format!("{DOWNLOAD_OP}: 目录无效: {e}")))?;
    let local_dir = local_dir.canonicalize().unwrap_or(local_dir);

    run_transfer(
        app,
        &state,
        transfer_id,
        sources,
        Endpoint::Local,
        local_dir.to_string_lossy().to_string(),
    )
    .await
    .map(Some)
}

async fn run_transfer(
    app: AppHandle,
    state: &AppState,
    transfer_id: String,
    sources: Vec<String>,
    destination_endpoint: Endpoint,
    destination_dir: String,
) -> CommandResult<FileTransferResult> {
    let dest_is_remote = matches!(destination_endpoint, Endpoint::Remote { .. });
    let (is_dest_dir, _) = metadata(&destination_endpoint, &destination_dir).await?;
    if !is_dest_dir {
        return Err(SerializableError::validation(format!(
            "{OP}: 目标不是目录: {destination_dir}"
        )));
    }

    let mut tracker = ProgressTracker::new(app, transfer_id.clone());
    tracker.emit(true);
    let mut plans = Vec::with_capacity(sources.len());
    let mut reserved_destinations = HashSet::new();
    for raw_source in sources {
        let (source_endpoint, source) =
            endpoint_for_source(state, &raw_source, dest_is_remote).await?;
        if source_endpoint.same_location(&destination_endpoint)
            && path_is_within(&destination_dir, &source)
        {
            return Err(SerializableError::validation(format!(
                "{OP}: 不能把目录复制到其自身内部: {source}"
            )));
        }
        let name = source_name(&source_endpoint, &source)?;
        let final_root = unique_destination(
            &destination_endpoint,
            &destination_dir,
            &name,
            &reserved_destinations,
        )
        .await?;
        reserved_destinations.insert(final_root.clone());
        let items = scan_source(&source_endpoint, &source).await?;
        let source_is_dir = metadata(&source_endpoint, &source).await?.0;
        tracker.payload.total_bytes = tracker
            .payload
            .total_bytes
            .saturating_add(items.iter().map(|item| item.size).sum::<u64>());
        tracker.payload.total_files += items.iter().filter(|item| !item.is_dir).count() as u64;
        plans.push((source_endpoint, source, source_is_dir, final_root, items));
    }

    tracker.payload.phase = "transferring".to_string();
    tracker.emit(true);
    let mut final_paths = Vec::with_capacity(plans.len());
    for (source_endpoint, source, source_is_dir, final_root, items) in plans {
        if source_is_dir {
            create_directory(&destination_endpoint, &final_root).await?;
            for item in items {
                let destination =
                    endpoint_join(&destination_endpoint, &final_root, &item.relative_segments);
                if item.is_dir {
                    create_directory(&destination_endpoint, &destination).await?;
                } else {
                    tracker.payload.current_path = Some(item.source.clone());
                    tracker.emit(true);
                    copy_file(
                        &source_endpoint,
                        &item.source,
                        &destination_endpoint,
                        &destination,
                        &mut tracker,
                    )
                    .await?;
                    tracker.payload.transferred_files += 1;
                    tracker.emit(true);
                }
            }
        } else {
            tracker.payload.current_path = Some(source.clone());
            tracker.emit(true);
            copy_file(
                &source_endpoint,
                &source,
                &destination_endpoint,
                &final_root,
                &mut tracker,
            )
            .await?;
            tracker.payload.transferred_files += 1;
            tracker.emit(true);
        }
        final_paths.push(final_root);
    }

    tracker.payload.phase = "completed".to_string();
    tracker.payload.current_path = None;
    tracker.payload.transferred_bytes = tracker.payload.total_bytes;
    tracker.emit(true);
    Ok(FileTransferResult {
        transfer_id,
        final_paths,
        total_bytes: tracker.payload.total_bytes,
        total_files: tracker.payload.total_files,
    })
}
