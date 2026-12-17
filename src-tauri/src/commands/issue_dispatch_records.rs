//! 派出记录（待办历史 F3）的只读命令：每一次把任务派给同事的结果，宿主从任务历史推导
//! （[`crate::issues::colleague::dispatch_records`]）。只读本机库，不连 UB、不写库、不广播。

use crate::commands::error::CommandResult;
use crate::issues::colleague::dispatch_records::IssueDispatchRecord;
use crate::state::AppState;
use tauri::State;

/// 派出记录，新的在前；`issue_id` 给了只看那一条任务（详情页右栏），为空看全部（「已结束」里的派出记录）。
#[tauri::command]
#[specta::specta]
pub async fn issue_dispatch_records(
    state: State<'_, AppState>,
    issue_id: Option<String>,
) -> CommandResult<Vec<IssueDispatchRecord>> {
    super::issue_view_core::dispatch_records(state.inner(), issue_id).await
}
