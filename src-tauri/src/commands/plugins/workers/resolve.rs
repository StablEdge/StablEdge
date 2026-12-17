//! Worker 服务解析：把已安装插件声明的必需服务解析成 `plugin_worker_resolution` 行。
//!
//! 经 `support.rs` 以 `#[path]` 挂载并转出 `resolve_all_plugins`，`workers.rs` 的引用不变。

use super::worker_error;
use crate::commands::error::CommandResult;
use crate::state::AppState;

pub(crate) fn resolve_all_plugins(state: &AppState) -> CommandResult<()> {
    resolve_registered_plugins(state.plugin_manager.registry(), &state.user_root())
}

/// 只解析 `list` 给出的已安装插件：卸载墓碑与预览锚点行不会得到解析行。
fn resolve_registered_plugins(
    registry: &crate::plugin::registry::PluginRegistry,
    user_root: &std::path::Path,
) -> CommandResult<()> {
    let records = registry
        .list()
        .map_err(|error| worker_error(format!("PLUGIN_WORKER_DB:{error}")))?;
    for record in records {
        let value = serde_json::to_value(&record.manifest)
            .map_err(|error| worker_error(format!("PLUGIN_WORKER_MANIFEST:{error}")))?;
        crate::plugin_worker::resolver::resolve_manifest_services(user_root, &value)
            .map_err(worker_error)?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "support_resolve_tests.rs"]
mod resolve_tests;
