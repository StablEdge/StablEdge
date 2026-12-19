#[cfg(feature = "gui")]
use super::types::{PluginStorageEntry, PluginStorageOverview};
use super::{registry_error, types::PluginList};
use crate::commands::error::CommandResult;
#[cfg(feature = "gui")]
use crate::plugin::layout;
use crate::state::AppState;
#[cfg(feature = "gui")]
use tauri::State;

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_list(state: State<'_, AppState>) -> CommandResult<PluginList> {
    plugin_list_inner(&state).await
}

/// [`plugin_list`] 的主体（不带 tauri 类型，终端桥直接调）。
pub async fn plugin_list_inner(state: &AppState) -> CommandResult<PluginList> {
    tracing::debug!(operation = "plugin_list", "plugin command");
    let plugins = state
        .plugin_manager
        .registry()
        .list()
        .map_err(registry_error)?;
    // `uninstalled` 是卸载墓碑（阻止官方 seed 自动重装），对 UI 不可见。
    // 不开放插件的平台上一律不列：整份拷贝数据目录带来的记录留在库里，界面上不出现。
    let open = crate::plugin::availability::open();
    Ok(plugins
        .into_iter()
        .filter(|record| open && record.status != "uninstalled")
        .collect())
}

/// 插件数据目录的占用概览，供能力中心展示「插件数据占了多少、在哪」。
///
/// 只统计仍在注册表里的插件；`plugindata` 下的孤儿目录（卸载时保留数据、或
/// 清理失败留下的残骸）不单独列，但会计入 `total_bytes`，否则用户看到的总量
/// 和文件夹属性对不上。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_storage_overview(
    state: State<'_, AppState>,
) -> CommandResult<PluginStorageOverview> {
    tracing::debug!(operation = "plugin_storage_overview", "plugin command");
    let data_root = state.plugin_data_dir();
    let records = state
        .plugin_manager
        .registry()
        .list()
        .map_err(registry_error)?;

    let mut plugins: Vec<PluginStorageEntry> = records
        .into_iter()
        .filter(|record| record.status != "uninstalled")
        .map(|record| PluginStorageEntry {
            bytes: layout::plugin_data_usage(&data_root, &record.plugin_id),
            plugin_id: record.plugin_id,
        })
        .collect();
    plugins.sort_by(|a, b| {
        b.bytes
            .cmp(&a.bytes)
            .then_with(|| a.plugin_id.cmp(&b.plugin_id))
    });

    Ok(PluginStorageOverview {
        total_bytes: layout::directory_usage(&data_root),
        data_root: data_root.to_string_lossy().into_owned(),
        plugins,
    })
}
