//! 侧栏分组的图形版命令：只做 `crate::host::context()` 与错误形状转换，读写全在
//! `crate::folders_core`（终端桥、手机随行调的是同一套）。写命令带 `scope_token`，账号作用域
//! 校验在 core 里做（与 `thread_safety_*` 同口径）。

use crate::commands::error::{CommandResult, SerializableError};
use crate::folders_core::{
    self as folders, codes::FOLDER_STORAGE_FAILED, FolderCreate, FolderError, FolderImportEntry,
    FolderImportResult, FolderPatch, FolderSnapshot, SidebarFolder,
};
use crate::host::context::HostContext;
use crate::state::AccountScopeToken;

fn ctx() -> CommandResult<&'static HostContext> {
    crate::host::context()
        .map_err(|error| SerializableError::retryable(FOLDER_STORAGE_FAILED, error))
}

fn map(error: FolderError) -> SerializableError {
    error.into_command_error()
}

/// 分组快照：给了 `workspace_id` 只回这一个项目（没有分组时 `folders` 为空），不给回所有有分组的项目。
#[tauri::command]
#[specta::specta]
pub async fn folders_list(workspace_id: Option<String>) -> CommandResult<Vec<FolderSnapshot>> {
    let ctx = ctx()?;
    match workspace_id {
        Some(workspace_id) => Ok(vec![folders::list(ctx, &workspace_id)
            .await
            .map_err(map)?]),
        None => folders::list_all(ctx).await.map_err(map),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn folders_create(
    workspace_id: String,
    name: String,
    icon: Option<String>,
    color: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<SidebarFolder> {
    let input = FolderCreate {
        workspace_id,
        name,
        icon,
        color,
    };
    folders::create(ctx()?, &scope_token, input)
        .await
        .map_err(map)
}

/// 改名 / 图标 / 颜色 / 置顶，只改给了的字段。
#[tauri::command]
#[specta::specta]
pub async fn folders_update(
    folder_id: String,
    name: Option<String>,
    icon: Option<String>,
    color: Option<String>,
    pinned: Option<bool>,
    scope_token: AccountScopeToken,
) -> CommandResult<SidebarFolder> {
    let patch = FolderPatch {
        name,
        icon,
        color,
        pinned,
    };
    folders::update(ctx()?, &scope_token, &folder_id, patch)
        .await
        .map_err(map)
}

/// 删分组，组里的对话回到项目根层。
#[tauri::command]
#[specta::specta]
pub async fn folders_delete(
    folder_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    folders::delete(ctx()?, &scope_token, &folder_id)
        .await
        .map_err(map)
}

/// 按给定顺序重排；没列出的接在后面，不属于这个项目或重复的 id 报 `FOLDER_REORDER_MISMATCH`。
#[tauri::command]
#[specta::specta]
pub async fn folders_reorder(
    workspace_id: String,
    ordered_ids: Vec<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    folders::reorder(ctx()?, &scope_token, &workspace_id, ordered_ids)
        .await
        .map_err(map)
}

/// 把对话移进分组；`folder_id` 为 `null` 是移出。
#[tauri::command]
#[specta::specta]
pub async fn folders_move_thread(
    thread_id: String,
    folder_id: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    folders::move_thread(ctx()?, &scope_token, &thread_id, folder_id)
        .await
        .map_err(map)
}

/// 旧 localStorage `se_sidebar_folders_v1` 的一次性导入；已导入过回 0。没有旧数据也要调一次（空数组）。
#[tauri::command]
#[specta::specta]
pub async fn folders_import(
    entries: Vec<FolderImportEntry>,
    scope_token: AccountScopeToken,
) -> CommandResult<FolderImportResult> {
    let imported = folders::import(ctx()?, &scope_token, entries)
        .await
        .map_err(map)?;
    Ok(FolderImportResult { imported })
}
