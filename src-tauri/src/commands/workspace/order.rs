//! 侧栏项目手动排序命令（0.4.4 任务二十一第 31 项，薄入口）。主体在
//! `commands::workspace_core::manage::set_order`，规则见 `storage::db::workspace_order`。

use tauri::State;

use crate::commands::error::CommandResult;
use crate::commands::workspace_core::manage;
use crate::state::{AccountScopeToken, AppState};

use super::workspace_write_guard;

/// 写回侧栏可见项目的完整顺序（置顶段在前、普通段在后，与列表一致），不改置顶状态。
/// 成功后广播 `workspace_order_changed`，各窗口重新拉列表保持一致。
#[tauri::command]
#[specta::specta]
pub async fn workspace_set_order(
    state: State<'_, AppState>,
    uuids: Vec<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = workspace_write_guard(&state, &scope_token, "workspace_set_order").await?;
    manage::set_order(&state, &uuids)
}
