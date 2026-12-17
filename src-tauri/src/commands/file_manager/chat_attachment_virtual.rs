//! `chat_attachment_paste_virtual_files`（0010）：微信、Outlook 等应用复制文件时剪贴板里只有
//! 虚拟文件（`FileGroupDescriptorW` + `FileContents`），没有 CF_HDROP 路径，`fs_clipboard_file_paths`
//! 读到的是空列表。这里让宿主按描述读出内容，逐个存进 `{thread_id}/in/`（与粘贴图片同一落点，
//! 见 [`store_in_bytes`]），前端再按普通附件落 chip。读取、文件名净化与上限在 [`crate::clipboard`]。

use crate::clipboard::{read_virtual_files, VirtualPasteSkipReason};
use crate::commands::error::CommandResult;
use crate::state::{AccountScopeToken, AppState};
use serde::Serialize;
use std::path::{Path, PathBuf};
#[cfg(feature = "gui")]
use tauri::State;

use super::attachment_guard::validate_attachment_thread_id;
use super::chat_attachment::store_in_bytes;
use super::thumbnail::make_thumbnail_data_url;
use super::types::chat_attachment_err;

const OP: &str = "chat_attachment_paste_virtual_files";

/// 存好的一个虚拟文件；`name` 是净化后的原文件名（chip 上显示它，落盘名是 `tf-*`）。
#[derive(Debug, Serialize, specta::Type)]
pub struct VirtualPastedFile {
    pub id: String,
    pub name: String,
    pub size: u64,
    pub stored_path: String,
    pub is_image: bool,
    /// 长边 ≤512 的小图 Data URL；非图片或解码失败为空串。
    pub thumbnail_data_url: String,
}

/// `found == false`：剪贴板里没有虚拟文件，前端按原流程继续；否则 `skipped` 非空（或一个都没存成）
/// 时前端提示用户改用拖入。
#[derive(Debug, Serialize, specta::Type)]
pub struct VirtualPasteResult {
    pub found: bool,
    pub files: Vec<VirtualPastedFile>,
    pub skipped: Vec<VirtualPasteSkipReason>,
}

/// 读取剪贴板里的虚拟文件并存为对话输入附件。
///
/// 失败语义：
/// - scope_token 缺失 / 失效 → `SCOPE_STALE`；账号切换中 → `SCOPE_WRITE_FROZEN`；
/// - thread_id 不合法 → `VALIDATION_FAILED`；
/// - 打不开剪贴板等整体失败 → `CHAT_ATTACHMENT_OP_FAILED`。
///
/// 单个文件超限、格式不支持、读取或落盘失败不报错，记进 `skipped`，其余照常存。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn chat_attachment_paste_virtual_files(
    state: State<'_, AppState>,
    thread_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<VirtualPasteResult> {
    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, OP).await?;
    validate_attachment_thread_id(OP, &thread_id)?;
    let conversations_dir = state.conversations_dir();
    crate::runtime::spawn_blocking(move || paste_into(conversations_dir, thread_id))
        .await
        .map_err(|e| chat_attachment_err(OP, "join", e))?
}

fn paste_into(conversations_dir: PathBuf, thread_id: String) -> CommandResult<VirtualPasteResult> {
    let started = std::time::Instant::now();
    let read = read_virtual_files(move |name, bytes| {
        let size = bytes.len() as u64;
        let record =
            store_in_bytes(&conversations_dir, &thread_id, &bytes, name, OP).map_err(|error| {
                // 落盘错误的 message 带路径：只记错误码。
                tracing::warn!(op = OP, code = %error.code, "virtual clipboard file not stored");
            })?;
        let thumbnail_data_url = make_thumbnail_data_url(Path::new(&record.stored_path), name);
        Ok(VirtualPastedFile {
            id: record.id,
            name: name.to_owned(),
            size,
            stored_path: record.stored_path,
            is_image: record.is_image,
            thumbnail_data_url,
        })
    })
    .map_err(|e| chat_attachment_err(OP, "clipboard", e))?;
    // 只记个数与耗时，不记文件名和内容。
    tracing::info!(
        op = OP,
        found = read.found,
        stored = read.items.len(),
        skipped = read.skipped.len(),
        elapsed_ms = started.elapsed().as_millis() as u64,
        "virtual clipboard files pasted"
    );
    Ok(VirtualPasteResult {
        found: read.found,
        files: read.items,
        skipped: read.skipped,
    })
}
