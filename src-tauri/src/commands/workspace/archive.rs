//! 项目归档命令（0.4.7，薄入口）：`workspace_set_archived`。主体在
//! `commands::workspace_core::manage::set_archived`（终端桥共用），错误码与载荷在 `commands::archive_core`。

use tauri::State;

use crate::commands::error::CommandResult;
use crate::commands::workspace_core::manage;
use crate::state::{AccountScopeToken, AppState};

use super::{workspace_write_guard, WorkspaceInfo};

/// 归档（`archived = true`）或恢复（`false`）项目，返回最新的 `WorkspaceInfo`。
///
/// 归档时名下有对话在运行就拒绝（`ARCHIVE_THREAD_RUNNING`，`details.runningThreadIds`）。
/// 已是目标状态时原样返回、时间不变、不广播；状态实际变化时广播 `workspace_archive_changed`。
#[tauri::command]
#[specta::specta]
pub async fn workspace_set_archived(
    state: State<'_, AppState>,
    uuid: String,
    archived: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<WorkspaceInfo> {
    let _scope_guard =
        workspace_write_guard(&state, &scope_token, "workspace_set_archived").await?;
    manage::set_archived(&state, &uuid, archived).await
}
