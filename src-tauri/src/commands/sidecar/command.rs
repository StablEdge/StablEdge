//! sidecar 域的 Tauri command（只在 GUI 宿主编译）。
//!
//! 从 `commands/sidecar.rs` 原样移出；代发主体、重启流程与校验仍在上层模块，终端桥直接调。

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};

use super::{
    current_sidecar_generation, restart_sidecar, sidecar_json_request_inner, sidecar_proxy_client,
    sidecar_proxy_response, sidecar_proxy_transport_err, validate_filename,
    validate_kb_upload_path, SidecarJsonRequest, SidecarJsonResponse, SidecarKbUploadRequest,
    MULTIPART_FIELD_FILE, MULTIPART_FIELD_PATH,
};
use crate::commands::agent::constants::sidecar_codes;
use crate::commands::error::{CommandResult, SerializableError};
use crate::state::{AppState, SidecarLifecycle};
use tauri::AppHandle;

/// sidecar 知识库上传路由（`python/app/api/kb_routes.py`）。
const KB_UPLOAD_ROUTE: &str = "/api/v1/kb/upload";

/// 读取 sidecar 当前生命周期快照。
///
/// 永远成功：即使 sidecar 尚未 spawn 完成，返回 `{ "status": "unknown" }`。
/// 返回类型显式写作 `CommandResult<_>`（而非裸 `SidecarLifecycle`）是为了与
/// §2.3 "所有 command 返回 `Result<T, SerializableError>`" 的全局约定对齐，
/// 便于未来把 `state.sidecar_lifecycle` 的读取改成可失败源时无需改签名。
#[tauri::command]
#[specta::specta]
pub async fn sidecar_lifecycle_state(
    state: tauri::State<'_, AppState>,
) -> CommandResult<SidecarLifecycle> {
    Ok(state.sidecar_lifecycle.read().await.clone())
}

/// 停止旧 sidecar（若存在）并重新执行启动 + post-init 流程。
///
/// 返回最新 lifecycle 快照。重试失败不通过 `Err` 表达，而是返回
/// `Ok(Failed { ... })`，这样前端能稳定展示失败 code/message。
#[tauri::command]
#[specta::specta]
pub async fn sidecar_restart(
    app_handle: AppHandle,
    state: tauri::State<'_, AppState>,
) -> CommandResult<SidecarLifecycle> {
    let _ = app_handle; // 1c：命令签名不动，app_handle 不再使用，第 2 步删
    let _guard = state.sidecar_lifecycle_lock.lock().await;
    Ok(restart_sidecar(&state).await)
}

/// 仅当 lifecycle 仍为 `Unknown` 时执行重启。
///
/// 供前端 unknown 超时兜底使用：如果首次启动已经在排队期间完成为 Ready /
/// Failed，则直接返回当前 Host 快照，避免自动兜底误杀健康 sidecar。
#[tauri::command]
#[specta::specta]
pub async fn sidecar_restart_if_unknown(
    app_handle: AppHandle,
    state: tauri::State<'_, AppState>,
) -> CommandResult<SidecarLifecycle> {
    let _ = app_handle; // 1c：命令签名不动，app_handle 不再使用，第 2 步删
    let _guard = state.sidecar_lifecycle_lock.lock().await;
    let current = state.sidecar_lifecycle.read().await.clone();
    if !matches!(current, SidecarLifecycle::Unknown) {
        return Ok(current);
    }

    Ok(restart_sidecar(&state).await)
}

/// 由 Host 代发前端的 sidecar JSON 请求。
///
/// sidecar 不再监听任何端口，前端只能经本命令由宿主走私有管道代发；宿主专用路由
/// 在这里直接拒（见 `host_only`）。
///
/// 同时是 **scope 丢失的唯一观测点**：sidecar 进程若在宿主不知情时丢了
/// scope，之后所有
/// `require_scope` 路由退化成 `SCOPE_NOT_PUSHED`。这里识别该拒绝、补推一次
/// scope 再重放一次请求，详见 [`crate::state::resync_sidecar_scope`]。
#[tauri::command]
#[specta::specta]
pub async fn sidecar_json_request(
    state: tauri::State<'_, AppState>,
    request: SidecarJsonRequest,
) -> CommandResult<SidecarJsonResponse> {
    sidecar_json_request_inner(&state, request).await
}

/// 由 Host 代发 KB 上传 multipart 请求，避免 `FormData` 从 WebView 直连 sidecar。
///
/// 与 [`sidecar_json_request`] 不同，这里**不做** scope 丢失自愈：重放需要把整份
/// 文件 bytes 再留一份，而上传总发生在 KB 树加载之后——那条 JSON 请求已经把
/// scope 补回来了。
#[tauri::command]
#[specta::specta]
pub async fn sidecar_kb_upload(
    state: tauri::State<'_, AppState>,
    request: SidecarKbUploadRequest,
) -> CommandResult<SidecarJsonResponse> {
    validate_filename(&request.filename)?;
    validate_kb_upload_path(&request.path)?;

    let generation = current_sidecar_generation(&state).await?;
    let bytes = BASE64_STANDARD
        .decode(request.content_base64.as_bytes())
        .map_err(|e| {
            SerializableError::new(sidecar_codes::OP_FAILED, format!("kb_upload.decode: {e}"))
        })?;

    let form = super::multipart::file_and_text(
        MULTIPART_FIELD_FILE,
        &request.filename,
        &bytes,
        MULTIPART_FIELD_PATH,
        &request.path,
    );
    let resp = sidecar_proxy_client(generation)
        .post(KB_UPLOAD_ROUTE)
        .body(&form.content_type, form.body)
        .send()
        .await
        .map_err(sidecar_proxy_transport_err)?;
    sidecar_proxy_response(resp).await
}
