//! `edit` 域：对话级改动汇总（聊天输入框上方的"N 个文件 · 撤销 / 保留"）。
//!
//! 数据来自安全网关写前钩子记下的基线（见 `crate::edit_cache::changes`），与 agent
//! 自己报告了什么无关。撤销只写回网关当初记录的原路径，并逐个按 agent 写入同一口径
//! （`validate_path_for_thread`）重新授权，不会比 agent 本身能写的范围更大。

use std::collections::HashSet;

use tauri::State;

use crate::commands::edit_session::codes;
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::scope_guard::account_write_guard;
use crate::edit_cache::{
    self, EditBatch, EditChange, EditChangeDiff, EditChangeOwner, EditUndoResponse,
};
use crate::state::{AccountScopeToken, AppState};

fn checked_thread(op: &str, thread_id: &str) -> CommandResult<()> {
    let unsafe_id =
        thread_id.is_empty() || thread_id.contains(['/', '\\']) || thread_id.contains("..");
    if unsafe_id {
        return Err(SerializableError::validation(format!(
            "{op}.thread_id: invalid thread id"
        )));
    }
    Ok(())
}

async fn blocking<T: Send + 'static>(
    op: &'static str,
    work: impl FnOnce() -> T + Send + 'static,
) -> CommandResult<T> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| SerializableError::new(codes::CHANGES_FAILED, format!("{op}: {e}")))
}

/// 本对话自上次保留以来改动过的文件，按首次改动先后排列。
#[tauri::command]
#[specta::specta]
pub async fn edit_changes_list(
    state: State<'_, AppState>,
    thread_id: String,
) -> CommandResult<Vec<EditChange>> {
    const OP: &str = "edit_changes_list";
    checked_thread(OP, &thread_id)?;
    let user_root = state.user_root();
    blocking(OP, move || edit_cache::list_changes(&user_root, &thread_id)).await
}

/// 单个文件的基线与当前文本；二进制或过大时为 `None`。
#[tauri::command]
#[specta::specta]
pub async fn edit_change_diff(
    state: State<'_, AppState>,
    thread_id: String,
    path: String,
) -> CommandResult<Option<EditChangeDiff>> {
    const OP: &str = "edit_change_diff";
    checked_thread(OP, &thread_id)?;
    let user_root = state.user_root();
    blocking(OP, move || {
        edit_cache::change_diff(&user_root, &thread_id, &path)
    })
    .await
}

/// 跨对话按路径找待审改动：当前账号、`workspace_uuid`（`None` = 全局对话）名下所有对话
/// 与其子代理工作树作用域里，对 `path` 还没保留 / 撤销的改动，按最近写入从新到旧。
#[tauri::command]
#[specta::specta]
pub async fn edit_changes_find_by_path(
    state: State<'_, AppState>,
    workspace_uuid: Option<String>,
    path: String,
) -> CommandResult<Vec<EditChangeOwner>> {
    const OP: &str = "edit_changes_find_by_path";
    let user_root = state.user_root();
    blocking(OP, move || {
        edit_cache::find_pending_in_project(&user_root, workspace_uuid.as_deref(), &path, |id| {
            crate::git_worktree::subagent_overlay(id).map(|o| o.parent_thread_id.clone())
        })
    })
    .await?
    .map_err(|e| SerializableError::new(codes::CHANGES_FAILED, format!("{OP}: {e}")))
}

/// 保留改动（`paths` 省略 = 本对话全部）；返回清掉的条目数。
#[tauri::command]
#[specta::specta]
pub async fn edit_changes_keep(
    state: State<'_, AppState>,
    thread_id: String,
    paths: Option<Vec<String>>,
    scope_token: AccountScopeToken,
) -> CommandResult<u32> {
    const OP: &str = "edit_changes_keep";
    let _scope_guard = account_write_guard(&state, &scope_token, OP).await?;
    checked_thread(OP, &thread_id)?;
    let user_root = state.user_root();
    blocking(OP, move || {
        edit_cache::keep_changes(&user_root, &thread_id, paths.as_deref())
    })
    .await
}

/// 部分保留：把 `path` 的基线换成 `content`（编辑器逐块保留）；返回是否有该文件的记录。
#[tauri::command]
#[specta::specta]
pub async fn edit_change_set_baseline(
    state: State<'_, AppState>,
    thread_id: String,
    path: String,
    content: String,
    scope_token: AccountScopeToken,
) -> CommandResult<bool> {
    const OP: &str = "edit_change_set_baseline";
    let _scope_guard = account_write_guard(&state, &scope_token, OP).await?;
    checked_thread(OP, &thread_id)?;
    let user_root = state.user_root();
    blocking(OP, move || {
        edit_cache::set_baseline(&user_root, &thread_id, &path, &content)
    })
    .await?
    .map_err(|e| SerializableError::new(codes::CHANGES_FAILED, format!("{OP}: {e}")))
}

/// 本对话还能按批次撤销的应用批次（子代理集成分支「应用到工作区」）。
#[tauri::command]
#[specta::specta]
pub async fn edit_batches_list(
    state: State<'_, AppState>,
    thread_id: String,
) -> CommandResult<Vec<EditBatch>> {
    const OP: &str = "edit_batches_list";
    checked_thread(OP, &thread_id)?;
    let user_root = state.user_root();
    blocking(OP, move || edit_cache::list_batches(&user_root, &thread_id)).await
}

/// 只退回一个应用批次的写入（`paths` 省略 = 整批），主 Agent 之前对同一文件的改动留着。
#[tauri::command]
#[specta::specta]
pub async fn edit_batch_undo(
    state: State<'_, AppState>,
    thread_id: String,
    batch_id: String,
    paths: Option<Vec<String>>,
    scope_token: AccountScopeToken,
) -> CommandResult<EditUndoResponse> {
    const OP: &str = "edit_batch_undo";
    let _scope_guard = account_write_guard(&state, &scope_token, OP).await?;
    checked_thread(OP, &thread_id)?;
    let writable = writable_paths(&state, &thread_id, OP).await?;
    let user_root = state.user_root();
    blocking(OP, move || {
        edit_cache::undo_batch(&user_root, &thread_id, &batch_id, paths.as_deref(), |p| {
            writable.contains(p)
        })
    })
    .await
}

/// 改动列表里本对话仍可写的路径（撤销只写回这些）。
async fn writable_paths(
    state: &AppState,
    thread_id: &str,
    op: &'static str,
) -> CommandResult<HashSet<String>> {
    let listed = {
        let (root, thread) = (state.user_root(), thread_id.to_string());
        blocking(op, move || edit_cache::list_changes(&root, &thread)).await?
    };
    let guard = state.fs_guard.read().await;
    Ok(listed
        .into_iter()
        .map(|c| c.path)
        .filter(|p| guard.validate_path_for_thread(p, Some(thread_id)).is_ok())
        .collect())
}

/// 撤销改动（`paths` 省略 = 本对话全部）：改过的还原为基线，新建的删除。
#[tauri::command]
#[specta::specta]
pub async fn edit_changes_undo(
    state: State<'_, AppState>,
    thread_id: String,
    paths: Option<Vec<String>>,
    scope_token: AccountScopeToken,
) -> CommandResult<EditUndoResponse> {
    const OP: &str = "edit_changes_undo";
    let _scope_guard = account_write_guard(&state, &scope_token, OP).await?;
    checked_thread(OP, &thread_id)?;
    let writable = writable_paths(&state, &thread_id, OP).await?;
    let user_root = state.user_root();
    blocking(OP, move || {
        edit_cache::undo_changes(&user_root, &thread_id, paths.as_deref(), |p| {
            writable.contains(p)
        })
    })
    .await
}
