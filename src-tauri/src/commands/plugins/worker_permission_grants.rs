//! Worker 页的权限授权列表（Q-169）：授予 / 撤销仍走 `plugin_worker_grant_permission`，
//! 这里只读，供授权页标出 7c 之前授予、现在需要重新确认的 `agent.context` / `agent.events`。
//! 判定与起点见 `plugin_worker::agent_grant_epoch`。

#[cfg(feature = "gui")]
use tauri::State;

use crate::commands::error::{CommandResult, SerializableError};
use crate::plugin_worker::agent_grant_epoch::{
    list_worker_permission_grants, PluginWorkerPermissionGrant,
};
use crate::state::AppState;

/// 列出未撤销的 Worker 权限授权（不含执行策略与服务策略）；`plugin_id` 为空时列出全部插件。
/// `needs_reconfirm=true` 的行不放行调用，用户在 Worker 页重新授予后生效。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_worker_permission_list(
    state: State<'_, AppState>,
    plugin_id: Option<String>,
) -> CommandResult<Vec<PluginWorkerPermissionGrant>> {
    list_worker_permission_grants(&state.user_root(), plugin_id.as_deref()).map_err(|error| {
        SerializableError::new("PLUGIN_WORKER_DB", format!("PLUGIN_WORKER_DB:{error}"))
    })
}
