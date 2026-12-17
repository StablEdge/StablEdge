//! Controlled plugin icon delivery: package-internal PNG only, hash verified.

#[cfg(feature = "gui")]
use tauri::State;

use super::registry_error;
use crate::commands::error::CommandResult;
use crate::plugin::icon_validate::read_plugin_icon_data_url;
use crate::state::AppState;

/// 展示期 fail-soft：任何不合规都返回 `None`，由前端回退占位图标。
/// 安装期已对声明了 `icon` 的包做硬校验（见 `plugin::icon_validate`）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_icon_data_url(
    state: State<'_, AppState>,
    plugin_id: String,
) -> CommandResult<Option<String>> {
    let record = state
        .plugin_manager
        .registry()
        .get(&plugin_id)
        .map_err(registry_error)?;
    let Some(record) = record else {
        return Ok(None);
    };
    Ok(read_plugin_icon_data_url(&record, &state.plugin_dir()))
}
