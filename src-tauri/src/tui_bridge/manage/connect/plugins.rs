//! `plugin.list` / `plugin.enable` / `plugin.disable` / `plugin.uninstall`：调
//! `commands::plugins::lifecycle_core`（图形版命令壳调的同一份）。
//!
//! 图形版启用后会按常驻名单当场开插件窗口；纯终端没有窗口，这一步不做（下次图形版启动照常开）。

use serde_json::{json, Value};

use super::views::{self, params};
use crate::commands::plugins::{lifecycle_core, plugin_list_inner};
use crate::plugin::installer::SOURCE_BUILTIN;
use crate::plugin::registry::PluginRecord;
use crate::tui_bridge::protocol::{required_str, BridgeResult};

/// scope 守卫里记的操作名（区别于图形版命令）。
const OP_ENABLE: &str = "tui_plugin_enable";
const OP_DISABLE: &str = "tui_plugin_disable";
const OP_UNINSTALL: &str = "tui_plugin_uninstall";

/// 插件记录 → 线上的一项。只给列表要的字段；权限、凭据等细节不在这里露。
pub(super) fn item_view(record: &PluginRecord) -> Value {
    let manifest = &record.manifest;
    let builtin = record.source == SOURCE_BUILTIN;
    json!({
        "plugin_id": record.plugin_id,
        "name": manifest.display_name.as_deref().unwrap_or(&manifest.name),
        "version": record.version,
        "status": record.status,
        "source": record.source,
        "builtin": builtin,
        "removable": !builtin,
    })
}

/// 回读注册表里这个插件的一项；已经不在（被卸载）时回 `null`。
async fn item_of(plugin_id: &str) -> BridgeResult {
    let state = crate::host::app_state();
    let list = plugin_list_inner(state).await.map_err(views::host_error)?;
    Ok(list
        .iter()
        .find(|record| record.plugin_id == plugin_id)
        .map(item_view)
        .unwrap_or(Value::Null))
}

pub(super) async fn list() -> BridgeResult {
    let state = crate::host::app_state();
    let list = plugin_list_inner(state).await.map_err(views::host_error)?;
    let plugins: Vec<Value> = list.iter().map(item_view).collect();
    Ok(json!({ "plugins": plugins }))
}

pub(super) async fn enable(params: &Value) -> BridgeResult {
    let plugin_id = required_str(params, params::PLUGIN_ID)?;
    let replace = views::flag(params, params::REPLACE_CONFLICTS)?;
    let state = crate::host::app_state();
    let _scope = views::write_guard(state, OP_ENABLE).await?;
    lifecycle_core::enable(state, plugin_id, replace)
        .await
        .map_err(views::host_error)?;
    item_of(plugin_id).await
}

pub(super) async fn disable(params: &Value) -> BridgeResult {
    let plugin_id = required_str(params, params::PLUGIN_ID)?;
    let state = crate::host::app_state();
    let _scope = views::write_guard(state, OP_DISABLE).await?;
    lifecycle_core::disable(state, plugin_id)
        .await
        .map_err(views::host_error)?;
    item_of(plugin_id).await
}

/// 卸载要宿主侧确认：没带 `confirm: true` 什么都不动。`purge_data` 必填，免得客户端漏传时
/// 默默按某一种处理。
pub(super) async fn uninstall(params: &Value) -> BridgeResult {
    let plugin_id = required_str(params, params::PLUGIN_ID)?;
    let purge_data = views::required_bool(params, params::PURGE_DATA)?;
    views::require_confirm(params)?;
    let state = crate::host::app_state();
    let _scope = views::write_guard(state, OP_UNINSTALL).await?;
    lifecycle_core::uninstall(state, plugin_id, purge_data)
        .await
        .map_err(views::host_error)?;
    Ok(json!({}))
}
