//! `chat_attachment_*` 的 Tauri command（只在 GUI 宿主编译）。
//!
//! 从 `chat_attachment.rs` 原样移出；落盘主体 `copy_local_into` / `store_in_bytes`
//! 仍在上层模块，插件包裹与专注截图直接调。

use super::super::types::{chat_attachment_err, AttachmentRecord};
use super::{copy_local_into, store_in_bytes, COPY_LOCAL_OP};
use crate::commands::error::{CommandResult, SerializableError};
use crate::state::{AccountScopeToken, AppState};
use tauri::State;

/// 把本地文件拷贝到 `{thread_id}/in/` 并追加到 manifest，返回登记记录。
///
/// 失败语义：
/// - scope_token 缺失 / 失效 → `SCOPE_STALE`；账号切换中 → `SCOPE_WRITE_FROZEN`（Q161⑧）。
/// - thread_id 不合法 / 源文件不存在 → `VALIDATION_FAILED`（入参校验）。
/// - 其他 IO / 序列化失败 → `CHAT_ATTACHMENT_OP_FAILED`。
///
/// **孤儿文件防护（评审修正）**：把 `read_in_manifest` 前置到 `fs::copy` 之
/// 前 —— manifest 损坏 / 读失败会 fail-fast，磁盘不会被污染；只有 manifest
/// 读通过后才落盘。若后续 `write_in_manifest` 仍然失败（磁盘满 / 权限丢失
/// 等罕见场景），best-effort `remove_file(stored_path)` 回滚刚刚拷贝的那份
/// 文件，避免"已落盘但未登记"的孤儿态。
#[tauri::command]
#[specta::specta]
pub async fn chat_attachment_copy_local(
    state: State<'_, AppState>,
    original_path: String,
    original_name: String,
    thread_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<AttachmentRecord> {
    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, COPY_LOCAL_OP)
            .await?;
    let conversations_dir = state.conversations_dir();
    // 拷贝、manifest 重写与缩略图解码都是同步 IO / CPU，不占 async worker。
    crate::runtime::spawn_blocking(move || {
        copy_local_into(&conversations_dir, original_path, original_name, thread_id)
    })
    .await
    .map_err(|e| chat_attachment_err(COPY_LOCAL_OP, "join", e))?
}

/// 保存粘贴的图片（base64）到 `{thread_id}/in/` 并追加到 manifest。
///
/// 与 [`chat_attachment_copy_local`] 同一个落点。此前粘贴的图片落在工作区
/// `.stabledge/.cache/image/`，于是"拖进来的文件 Agent 读得到、粘贴进来的图片读不到"——
/// 落点必须只有一处（[`thread_in_dir`]）。
///
/// 失败语义：
/// - thread_id 不合法 / base64 解码失败 → `VALIDATION_FAILED`（入参校验）。
/// - 其他 IO / 序列化失败 → `CHAT_ATTACHMENT_OP_FAILED`。
///
/// **孤儿文件防护（评审修正）**：同 [`chat_attachment_copy_local`]。
/// `read_in_manifest` 前置到 `fs::write` 之前；`write_in_manifest` 失败后
/// best-effort `remove_file` 回滚。
#[tauri::command]
#[specta::specta]
pub async fn chat_attachment_save_paste(
    state: State<'_, AppState>,
    base64_data: String,
    file_name: String,
    thread_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<AttachmentRecord> {
    use base64::Engine;
    const OP: &str = "chat_attachment_save_paste";
    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, OP).await?;

    let conversations_dir = state.conversations_dir();
    crate::runtime::spawn_blocking(move || {
        // 粘贴卡顿排查用：只记耗时与字节数，不记文件名和内容。
        let started = std::time::Instant::now();
        let raw = base64::engine::general_purpose::STANDARD
            .decode(&base64_data)
            .map_err(|e| SerializableError::validation(format!("{OP}.base64: {e}")))?;
        let decode_ms = started.elapsed().as_millis() as u64;
        let record = store_in_bytes(&conversations_dir, &thread_id, &raw, &file_name, OP);
        tracing::info!(
            op = OP,
            bytes = raw.len(),
            decode_ms,
            elapsed_ms = started.elapsed().as_millis() as u64,
            ok = record.is_ok(),
            "pasted attachment stored"
        );
        record
    })
    .await
    .map_err(|e| chat_attachment_err(OP, "join", e))?
}
