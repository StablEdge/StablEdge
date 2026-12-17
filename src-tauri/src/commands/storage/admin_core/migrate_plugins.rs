//! 插件数据迁移时停、起插件：只用插件管理器和 Worker 调度（两者都不依赖窗口），纯终端宿主也能做。
//!
//! - 停：列出已启用的插件，逐个停 Worker，再整体停插件进程。中途失败也把整张单子交回去，撤回时照单重启。
//! - 起：逐个起插件进程和 Worker；哪个没起来就记下它的 id，不回滚已经成功的迁移。

use crate::commands::error::CommandResult;
use crate::state::AppState;

use super::super::types::storage_err;

/// 插件记录里「已启用」的状态值。
const STATUS_ENABLED: &str = "enabled";

/// 要在迁移后重启的插件：`(plugin_id, version)`。
pub(super) type PluginList = Vec<(String, String)>;

/// 停插件的结果：`plugins` 是迁移前处于启用状态的全部插件（不管停没停成功都在里面，撤回时照单重启）。
pub(super) struct Stopped {
    pub plugins: PluginList,
    pub result: CommandResult<()>,
}

/// 已启用插件（只读，预览也用）。
pub(super) fn enabled_plugins(state: &AppState) -> CommandResult<PluginList> {
    Ok(state
        .plugin_manager
        .registry()
        .list()
        .map_err(|error| storage_err("storage_migrate.list_plugins", error))?
        .into_iter()
        .filter(|record| record.status == STATUS_ENABLED)
        .map(|record| (record.plugin_id, record.version))
        .collect())
}

/// 先停 Worker 再整体停插件进程。
pub(super) async fn stop_enabled(state: &AppState) -> CommandResult<Stopped> {
    let plugins = enabled_plugins(state)?;
    for (plugin_id, version) in &plugins {
        if let Err(error) = state.worker_broker.stop_plugin(plugin_id, version).await {
            return Ok(Stopped {
                plugins,
                result: Err(storage_err("storage_migrate.stop_plugin_worker", error)),
            });
        }
    }
    state.plugin_manager.stop_all().await;
    Ok(Stopped {
        plugins,
        result: Ok(()),
    })
}

/// 重启单子上的插件，返回没起来的插件 id（进程或 Worker 任一失败都算）。
pub(super) async fn restart(state: &AppState, plugins: &[(String, String)]) -> Vec<String> {
    let mut failed = Vec::new();
    for (plugin_id, version) in plugins {
        let mut ok = true;
        if let Err(error) = state.plugin_manager.start(plugin_id).await {
            tracing::warn!(plugin_id, error = ?error, "plugin restart after data migration failed");
            ok = false;
        }
        if let Err(error) = state
            .worker_broker
            .start_on_startup(plugin_id, version)
            .await
        {
            tracing::warn!(
                plugin_id,
                error,
                "plugin worker restart after data migration failed"
            );
            ok = false;
        }
        if !ok {
            failed.push(plugin_id.clone());
        }
    }
    failed
}
