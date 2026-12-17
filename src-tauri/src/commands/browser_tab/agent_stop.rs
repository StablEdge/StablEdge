//! 指示条「停止」入口：用户在编辑区浏览器标签上叫停 Agent 的写操作。
//!
//! 停止后该标签上的后续写动作返回 `AGENT_STOPPED_BY_USER`，直到同一对话开始新一轮
//! （宿主 `agent_send_message` → `user_tab::events::on_turn_start`）。成功停下时宿主发
//! `browser_tab_agent_acting_ended { reason: "stopped" }`。

use crate::commands::error::CommandResult;

/// 叫停 Agent 在 `tab_id` 上的操作。返回 `true` 表示确有进行中的操作被停下；没有进行中的
/// 操作时返回 `false`（幂等，不报错）。
#[tauri::command]
#[specta::specta]
pub async fn browser_tab_agent_stop(tab_id: String) -> CommandResult<bool> {
    Ok(crate::agent_browser::user_tab::events::stop(&tab_id))
}
