//! `cloud_open_cached` / `cloud_open_cancel` 两个 Tauri command（只在 GUI 宿主编译）。
//!
//! 从 `cloud_open/mod.rs` 原样移出；缓存、会话、预览 token 等共用逻辑仍在上层模块。

use super::super::types::fs_err;
use super::{
    cache, codes, fetch, is_valid_request_id, lock_in_flight, now_ms, parse_action, preview,
    preview_media_type, CloudOpenAction, CloudOpenResult, InFlight, MAX_FILE_BYTES,
};
use crate::commands::error::{CommandResult, SerializableError};
use crate::security::exec_guard;
use crate::state::AppState;
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};

/// 缓存总量上限；超出按最近使用时间回收。
const MAX_TOTAL_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const PROGRESS_EVENT: &str = crate::ipc::constants::events::CLOUD_OPEN_PROGRESS;
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(120);

/// `cloud_open_progress` 的 payload。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CloudOpenProgress {
    request_id: String,
    received_bytes: u64,
    total_bytes: u64,
}

/// 同一对象的下载串行化：后到的请求等前一个落盘后直接命中缓存。
fn object_lock(uuid: &str) -> Arc<tokio::sync::Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> = OnceLock::new();
    let locks = LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = match locks.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    guard.entry(uuid.to_string()).or_default().clone()
}

/// 下载（或复用）云盘对象并按 `action` 打开。
#[tauri::command]
#[specta::specta]
pub async fn cloud_open_cached(
    app: AppHandle,
    state: State<'_, AppState>,
    object_uuid: String,
    request_id: String,
    action: String,
) -> CommandResult<CloudOpenResult> {
    const OP: &str = "cloud_open_cached";
    let uuid = cache::normalize_object_uuid(&object_uuid)
        .ok_or_else(|| SerializableError::validation(format!("{OP}.object_uuid: 格式不正确")))?;
    let action = parse_action(&action)
        .ok_or_else(|| SerializableError::validation(format!("{OP}.action: 不支持的动作")))?;
    if !is_valid_request_id(&request_id) {
        return Err(SerializableError::validation(format!(
            "{OP}.request_id: 格式不正确"
        )));
    }
    let (_registered, cancel) = InFlight::register(&request_id);
    let session = fetch::open_session(&state).await?;
    let remote = fetch::fetch_object(&session, &uuid).await?;
    let file_name = cache::safe_file_name(&remote.name);
    // 预览先按文件名过媒体类型门：不是 PDF / 视频 / 音频就不下载。
    let preview_media = preview_media_type(OP, &action, &file_name)?;
    if action.launches() {
        // 按文件名先拦：可执行类根本不下载。
        exec_guard::ensure_system_openable(OP, Path::new(&file_name))?;
    }
    if remote.size_bytes > MAX_FILE_BYTES {
        return Err(SerializableError::new(
            codes::CLOUD_OPEN_TOO_LARGE,
            format!("{OP}: file exceeds {MAX_FILE_BYTES} bytes"),
        ));
    }

    let user_root = state.user_root();
    let root = cache::cache_root(&user_root);
    let lock = object_lock(&uuid);
    let _object_guard = lock.lock().await;
    let (path, reused) = match cache::lookup(&root, &uuid, &remote.revision, now_ms()) {
        Some(path) => (path, true),
        None => {
            let dir = cache::object_dir(&root, &uuid);
            std::fs::create_dir_all(&dir).map_err(|e| fs_err(OP, "create_dir", e))?;
            let part = dir.join(format!("{request_id}{}", cache::PART_SUFFIX));
            let mut last_emit = Instant::now() - PROGRESS_EMIT_INTERVAL;
            let total_bytes = remote.size_bytes;
            let emit = |received: u64, force: bool, last: &mut Instant| {
                if force || last.elapsed() >= PROGRESS_EMIT_INTERVAL {
                    let payload = CloudOpenProgress {
                        request_id: request_id.clone(),
                        received_bytes: received,
                        total_bytes,
                    };
                    let _ = app.emit(PROGRESS_EVENT, payload);
                    *last = Instant::now();
                }
            };
            emit(0, true, &mut last_emit);
            let received = fetch::download(&session, &uuid, &part, MAX_FILE_BYTES, &cancel, |n| {
                emit(n, false, &mut last_emit)
            })
            .await?;
            emit(received, true, &mut last_emit);
            let path = cache::commit(&root, &uuid, &part, &file_name, &remote.revision, now_ms())
                .map_err(|e| fs_err(OP, "commit", e))?;
            let evict_root = root.clone();
            // 正在预览的对象（还有活 token）也不能删。
            let mut keep = preview::live_object_uuids(&user_root);
            keep.push(uuid.clone());
            let _ = tokio::task::spawn_blocking(move || {
                cache::evict_lru(&evict_root, &keep, MAX_TOTAL_BYTES)
            })
            .await;
            (path, false)
        }
    };
    drop(_object_guard);
    if cancel.load(Ordering::SeqCst) {
        return Err(SerializableError::new(
            codes::CLOUD_OPEN_CANCELLED,
            "download cancelled",
        ));
    }
    run_action(OP, &path, action).await?;
    let preview_url = match preview_media {
        Some(media_type) => Some(
            preview::issue_preview_url(&user_root, &uuid, &path, media_type)
                .map_err(|e| fs_err(OP, "preview", e))?,
        ),
        None => None,
    };
    Ok(CloudOpenResult {
        path: path.to_string_lossy().into_owned(),
        reused,
        preview_url,
    })
}

async fn run_action(op: &'static str, path: &Path, action: CloudOpenAction) -> CommandResult<()> {
    match action {
        CloudOpenAction::System => {
            exec_guard::ensure_system_openable(op, path)?;
            crate::security::open_path(path).map_err(|e| fs_err(op, "open", e))
        }
        CloudOpenAction::Handler(token) => {
            super::super::open_handlers::open_checked(op, path.to_path_buf(), token).await
        }
        CloudOpenAction::Reveal => super::super::fs_local_ops::reveal_in_explorer(path)
            .map_err(|e| fs_err(op, "reveal", e)),
        CloudOpenAction::None | CloudOpenAction::Preview => Ok(()),
    }
}

/// 取消进行中的下载；没有这个请求时返回 `false`。
#[tauri::command]
#[specta::specta]
pub async fn cloud_open_cancel(request_id: String) -> CommandResult<bool> {
    let flag = lock_in_flight().get(&request_id).cloned();
    Ok(flag.is_some_and(|flag| {
        flag.store(true, Ordering::SeqCst);
        true
    }))
}
