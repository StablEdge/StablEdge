//! 调用方插件 Worker 对 unrestricted（本电脑模式）全局服务的逐服务授权（Q-60）。
//! 判定与存储见 `plugin_worker::broker::service_policy`，已授权列表见其子模块 `grants`。

#[cfg(feature = "gui")]
use tauri::State;

use crate::commands::error::{CommandResult, SerializableError};
use crate::plugin_worker::broker::service_policy::grants::{
    list_service_policy_grants, PluginWorkerServicePolicyGrant,
};
use crate::plugin_worker::broker::service_policy::{
    ensure_service_policy_grantable, service_declares_unrestricted, write_service_policy_grant,
};
use crate::state::AppState;

fn db_error(error: impl std::fmt::Display) -> SerializableError {
    SerializableError::new("PLUGIN_WORKER_DB", format!("PLUGIN_WORKER_DB:{error}"))
}

/// 授予或撤销「插件 `plugin_id` 的 Worker `worker_id` 以 unrestricted 调用 `service_id`」。
/// 授予前要求该 Worker 在 `required_services[]` 里声明了这个服务、且服务声明了 unrestricted；
/// 撤销后停掉已无已授权调用方的服务进程，还服务着别的调用方的进程保留。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_worker_grant_service_policy(
    state: State<'_, AppState>,
    plugin_id: String,
    worker_id: String,
    service_id: String,
    granted: bool,
) -> CommandResult<()> {
    let user_root = state.user_root();
    if granted {
        let record = state
            .plugin_manager
            .registry()
            .get(&plugin_id)
            .map_err(db_error)?
            .ok_or_else(|| {
                SerializableError::new("PLUGIN_WORKER_NOT_DECLARED", "PLUGIN_WORKER_NOT_DECLARED")
            })?;
        let declares = service_declares_unrestricted(&user_root, &service_id).map_err(db_error)?;
        ensure_service_policy_grantable(&record.manifest, &worker_id, &service_id, declares)
            .map_err(|code| SerializableError::new(code, code))?;
    }
    write_service_policy_grant(&user_root, &plugin_id, &worker_id, &service_id, granted)
        .map_err(db_error)?;
    if !granted {
        state
            .global_worker
            .release_service_caller(Some(&service_id), &plugin_id, Some(&worker_id))
            .await;
    }
    Ok(())
}

/// 列出未撤销的「插件 Worker → unrestricted 服务」授权（只读）；`plugin_id` 为空时列出全部插件。
/// `in_effect=false` 表示插件已不在、Worker 不再声明该服务或服务不再声明 unrestricted，
/// 这类行不会放行调用，仍可用 `plugin_worker_grant_service_policy` 撤销。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_worker_service_policy_list(
    state: State<'_, AppState>,
    plugin_id: Option<String>,
) -> CommandResult<Vec<PluginWorkerServicePolicyGrant>> {
    let registry = state.plugin_manager.registry();
    list_service_policy_grants(&state.user_root(), plugin_id.as_deref(), |id| {
        registry
            .get(id)
            .map(|record| record.map(|record| record.manifest))
            .map_err(|error| error.to_string())
    })
    .map_err(db_error)
}
