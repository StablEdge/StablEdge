//! Agent 常驻终端随对话收尾的命令（薄入口）。
//!
//! 对话删除、工作树移除由宿主自己在对应命令里结束终端；"关闭对话标签"只发生在
//! 前端，由前端在该对话没有在途流时调用本命令。只结束绑定到这条对话的 Agent
//! 终端，用户自己开的终端不受影响。

use crate::commands::error::CommandResult;
use crate::state::AppState;
use tauri::State;

/// 结束并移除绑定到 `thread_id` 的全部 Agent 常驻终端，返回结束的个数。
#[tauri::command]
#[specta::specta]
pub async fn terminal_close_agent_thread(
    state: State<'_, AppState>,
    thread_id: String,
) -> CommandResult<u32> {
    let closed = state.terminal.kill_agent_thread(&thread_id).await;
    tracing::debug!(thread_id = %thread_id, closed, "closed agent terminals of thread");
    Ok(u32::try_from(closed).unwrap_or(u32::MAX))
}
