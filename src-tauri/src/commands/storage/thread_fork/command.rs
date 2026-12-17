//! `thread_fork` 的 Tauri command（只在 GUI 宿主编译）：持锁、核对作用域令牌，主体在
//! [`super::fork_thread`]（纯终端宿主的手机分叉也走它）。

use tauri::{AppHandle, State};

use crate::commands::error::CommandResult;
use crate::state::{AccountScopeToken, AppState};

use super::super::types::ThreadInfo;
use super::ThreadForkRequest;

/// 从父对话的某个已完成回合分叉出一条新对话，返回新对话条目。
#[tauri::command]
#[specta::specta]
pub async fn thread_fork(
    _app: AppHandle,
    state: State<'_, AppState>,
    request: ThreadForkRequest,
    scope_token: AccountScopeToken,
) -> CommandResult<ThreadInfo> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(&state, Some(&scope_token), "thread_fork")?;
    super::fork_thread(&state, request).await
}
