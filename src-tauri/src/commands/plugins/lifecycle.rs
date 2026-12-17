//! 插件启用 / 停用 / 卸载的 tauri 命令薄壳（只在图形版里编）。实现在 [`super::lifecycle_core`]，
//! 终端桥调同一份；这里只多做图形版独有的一步：启用后按常驻名单当场开窗。

use super::lifecycle_core;
use crate::commands::error::CommandResult;
use crate::commands::scope_guard::account_write_guard;
use crate::plugin::window::resident;
use crate::state::{AccountScopeToken, AppState};
use tauri::State;

#[tauri::command]
#[specta::specta]
pub async fn plugin_enable(
    state: State<'_, AppState>,
    plugin_id: String,
    replace_conflicts: Option<bool>,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = account_write_guard(&state, &scope_token, "plugin_enable").await?;
    tracing::debug!(operation = "plugin_enable", plugin_id, "plugin command");
    lifecycle_core::enable(&state, &plugin_id, replace_conflicts == Some(true)).await?;
    resident::open_after_enable(&state, &plugin_id).await;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_disable(
    state: State<'_, AppState>,
    plugin_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = account_write_guard(&state, &scope_token, "plugin_disable").await?;
    tracing::debug!(operation = "plugin_disable", plugin_id, "plugin command");
    lifecycle_core::disable(&state, &plugin_id).await
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_uninstall(
    state: State<'_, AppState>,
    plugin_id: String,
    purge_data: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = account_write_guard(&state, &scope_token, "plugin_uninstall").await?;
    tracing::debug!(
        operation = "plugin_uninstall",
        plugin_id,
        purge_data,
        "plugin command"
    );
    lifecycle_core::uninstall(&state, &plugin_id, purge_data).await
}
