//! 办公室对话换项目的图形版命令：核对作用域令牌后交给 [`crate::team_core::workspace`]
//! （终端桥共用同一份主体）。

use crate::commands::error::CommandResult;
use crate::commands::scope_guard::account_write_guard;
use crate::state::{AccountScopeToken, AppState};
use crate::team::workspace_changes::TeamWorkspaceChange;
use crate::team_core::workspace;
use tauri::State;

/// 办公室换项目（`None` = 不绑定项目）；没变返回 `None`，变了返回这条切换记录。
#[tauri::command]
#[specta::specta]
pub async fn team_conversation_set_workspace(
    state: State<'_, AppState>,
    thread_id: String,
    workspace_uuid: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<Option<TeamWorkspaceChange>> {
    let _guard =
        account_write_guard(&state, &scope_token, "team_conversation_set_workspace").await?;
    workspace::set_workspace(&state, thread_id, workspace_uuid).await
}

/// 这间办公室换项目的记录，按时间先后。
#[tauri::command]
#[specta::specta]
pub async fn team_workspace_change_list(
    state: State<'_, AppState>,
    thread_id: String,
) -> CommandResult<Vec<TeamWorkspaceChange>> {
    workspace::list_changes(&state, thread_id).await
}
