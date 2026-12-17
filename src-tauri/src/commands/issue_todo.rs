//! 待办上云（Q242 / Q261）的本机写命令（薄入口）：删除、恢复、私密。主体在
//! [`super::issue_todo_core`]（终端桥共用），业务在 [`crate::issues::sync_shared::todo`]：团队版写完立即
//! 单独上传，失败由出站队列退避重试；Me 档只动本机。

use super::issue_todo_core as core;
use crate::commands::error::CommandResult;
use crate::issues::model::IssueRecord;
use crate::state::{AccountScopeToken, AppState};
use tauri::State;

/// 删除本人的待办（软删，未结束的以 cancelled 结束）；同步到 UB 为 DELETE。
#[tauri::command]
#[specta::specta]
pub async fn issue_delete(
    state: State<'_, AppState>,
    id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueRecord> {
    core::delete(state.inner(), &scope_token, id).await
}

/// 恢复已删除的待办：删除前未结束的重新打开（空闲），已结束的保持结束。
#[tauri::command]
#[specta::specta]
pub async fn issue_restore(
    state: State<'_, AppState>,
    id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueRecord> {
    core::restore(state.inner(), &scope_token, id).await
}

/// 标 / 取消私密（Q242 ①）：随同步上传，拉回后保留；钩子行也可改。
#[tauri::command]
#[specta::specta]
pub async fn issue_set_private(
    state: State<'_, AppState>,
    id: String,
    is_private: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueRecord> {
    core::set_private(state.inner(), &scope_token, id, is_private).await
}
