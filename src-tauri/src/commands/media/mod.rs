//! 媒体查看器的宿主命令：另存媒体副本、写入 PNG / JPEG（含「转为 PNG / JPG」写到原图同目录）。
//!
//! 只做薄入口（账号写保护 + 取状态），业务在 [`save_copy`] / [`write_image`] / [`sibling`]。
//! 安全取舍见 [`paths`]：目标路径是用户在系统保存对话框里选的，与 `agent_output_save_as`
//! 一致不过文件网关可写范围，但拒绝覆盖源文件、拒绝落进应用数据 / 安装目录；源文件照旧过读校验。
//! 设计见《媒体查看与图片编辑方案》§8。
//!
//! 门控按子模块分：另存副本（`codes` / `paths` / `save_copy`）终端桥也用，两种宿主都编；
//! 写图（`sibling` / `write_image`）和两条命令只在图形版编。

pub mod codes;
pub mod paths;
pub mod save_copy;
#[cfg(feature = "gui")]
pub mod sibling;
#[cfg(feature = "gui")]
pub mod write_image;

#[cfg(feature = "gui")]
use std::path::Path;

#[cfg(feature = "gui")]
use tauri::State;

#[cfg(feature = "gui")]
use crate::commands::error::CommandResult;
#[cfg(feature = "gui")]
use crate::commands::scope_guard::account_write_guard;
#[cfg(feature = "gui")]
use crate::state::{AccountScopeToken, AppState};

#[cfg(feature = "gui")]
use codes::{OP_SAVE_COPY, OP_WRITE_IMAGE};

/// 把本地媒体文件复制到用户选的路径，返回写入后的路径。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn media_save_copy(
    state: State<'_, AppState>,
    src_path: String,
    dest_path: String,
    scope_token: AccountScopeToken,
) -> CommandResult<String> {
    let _scope_guard = account_write_guard(&state, &scope_token, OP_SAVE_COPY).await?;
    let protected = paths::app_protected_roots(&state.user_root());
    let guard = state.fs_guard.read().await;
    save_copy::save_copy(&guard, &src_path, &dest_path, &protected).await
}

/// 把 PNG（base64）写到 `dest_path`，或写进 `thread_id` 对话的附件目录；返回最终路径。
///
/// `src_path` 是这张图的来源（有时），只用来拒绝「写回原图」。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn media_write_image(
    state: State<'_, AppState>,
    base64_png: String,
    src_path: Option<String>,
    dest_path: Option<String>,
    thread_id: Option<String>,
    file_name: String,
    scope_token: AccountScopeToken,
) -> CommandResult<String> {
    let _scope_guard = account_write_guard(&state, &scope_token, OP_WRITE_IMAGE).await?;
    let protected = paths::app_protected_roots(&state.user_root());
    let conversations_dir = state.conversations_dir();
    // 只给来源、不给目标与对话：「转为 PNG / JPG」写到原图同目录。这条路径不是用户在对话框里选的，
    // 来源须过文件网关读校验（与 `media_save_copy` 同口径），只在能读到的图片旁边写。
    let verified_source = match (&dest_path, &thread_id, &src_path) {
        (None, None, Some(src)) => {
            let guard = state.fs_guard.read().await;
            Some(save_copy::checked_source(OP_WRITE_IMAGE, &guard, src)?)
        }
        _ => None,
    };
    let source = verified_source
        .as_deref()
        .or_else(|| src_path.as_deref().map(Path::new));
    let target = write_image::pick_target(
        dest_path.as_deref().map(Path::new),
        source,
        thread_id.as_deref(),
        &conversations_dir,
    )?;
    write_image::write_image(&base64_png, target, &file_name, &protected).await
}
