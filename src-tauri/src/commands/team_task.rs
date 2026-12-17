//! 办公室看板与中途发言：读这间办公室的任务卡片；负责人这一轮还在跑时，把用户的话转给他
//! （主体在 [`crate::team_core::lead`]，终端桥共用）。
//! 卡片只由 sidecar 经网关 `/secure/team/task` 推进，这里只读。

use crate::commands::error::CommandResult;
use crate::state::AppState;
use crate::team::tasks::TeamTask;
use crate::team_core::lead;
use tauri::State;

/// 按派出先后。
#[tauri::command]
#[specta::specta]
pub async fn team_task_list(
    state: State<'_, AppState>,
    thread_id: String,
) -> CommandResult<Vec<TeamTask>> {
    lead::task_list(&state, thread_id).await
}

/// 负责人这一轮还在跑时，把用户的话放进他的收件箱，由 `team_wait` 交给他。
/// 返回 `false` 表示这一轮已经不在等了，前端改成排队发一条新消息。
#[tauri::command]
#[specta::specta]
pub async fn team_lead_message(
    state: State<'_, AppState>,
    thread_id: String,
    text: String,
) -> CommandResult<bool> {
    lead::lead_message(&state, &thread_id, &text).await
}
