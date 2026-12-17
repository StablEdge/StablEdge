//! 任务发起人显示名（待办历史 F5「按对方搜索」）的只读命令：从接入记录读出每条任务的发起人名字
//! （[`crate::issues::intake::actor_names`]）。只读本机库，不连 UB、不写库、不广播。

use super::issue_store::with_store;
use crate::commands::error::CommandResult;
use crate::issues::intake::actor_names::{self, IssueActorName};
use crate::state::AppState;
use tauri::State;

/// 有发起人名字的任务（每条任务至多一条），给列表搜索拼进「对方」的名字。
#[tauri::command]
#[specta::specta]
pub async fn issue_actor_names(state: State<'_, AppState>) -> CommandResult<Vec<IssueActorName>> {
    with_store(state.user_root(), |conn, _| actor_names::list(conn)).await
}
