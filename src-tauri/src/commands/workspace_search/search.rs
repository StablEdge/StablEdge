//! `workspace_search_start` 命令入口。

use crate::commands::error::CommandResult;
use crate::state::AppState;
use crate::workspace_search::search as engine;
use crate::workspace_search::types::{WorkspaceSearchRequest, WorkspaceSearchResult};
use tauri::{State, Window};

/// 发起一次工作区检索。检索根从**激活工作区**解析并经 `FileSecurityGuard`
/// 校验，前端不能传任意路径——`request.workspaceUuid` 只用于确认前端展示
/// 的工作区与 Host 侧激活工作区一致，不作为检索根来源。
///
/// 同一工作区上一次仍在途的检索会被自动取消（`status: "cancelled"`）。
#[tauri::command]
#[specta::specta]
pub async fn workspace_search_start(
    state: State<'_, AppState>,
    window: Window,
    request: WorkspaceSearchRequest,
) -> CommandResult<WorkspaceSearchResult> {
    engine::start(&state, window.label(), request).await
}
