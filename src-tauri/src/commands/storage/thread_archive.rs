//! 对话归档命令（0.4.7，薄入口）：`thread_set_archived`（批量归档 / 恢复）与 `thread_purge`
//! （彻底删除一条已归档对话）。主体在 [`super::thread_archive_core`]（终端桥共用），这里只持
//! `account_scope_write_lock` 读锁并核作用域。

use tauri::State;

use crate::commands::archive_core::ThreadArchiveResult;
use crate::commands::error::CommandResult;
use crate::state::{AccountScopeToken, AppState};

use super::thread_archive_core;

/// 批量归档（`archived = true`）或恢复（`false`）对话。
///
/// 归档时只要有一条正在运行就整批拒绝（`ARCHIVE_THREAD_RUNNING`），不写库；恢复不检查运行状态。
/// 不存在的 id 与隐藏线程跳过；有实际改动时广播一次 `thread_archive_changed`。
#[tauri::command]
#[specta::specta]
pub async fn thread_set_archived(
    state: State<'_, AppState>,
    thread_ids: Vec<String>,
    archived: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<ThreadArchiveResult> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        &state,
        Some(&scope_token),
        "thread_set_archived",
    )?;
    thread_archive_core::set_archived(&state, thread_ids, archived).await
}

/// 彻底删除一条已归档对话。校验顺序：不存在 → `ARCHIVE_TARGET_NOT_FOUND`，未归档 →
/// `THREAD_NOT_ARCHIVED`，正在运行 → `ARCHIVE_THREAD_RUNNING`；成功后广播 `kind = purged`。
#[tauri::command]
#[specta::specta]
pub async fn thread_purge(
    state: State<'_, AppState>,
    id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        &state,
        Some(&scope_token),
        "thread_purge",
    )?;
    thread_archive_core::purge(&state, &id).await
}
