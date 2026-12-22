//! 插件启用 / 停用 / 卸载的实现（从 `lifecycle.rs` 原样搬出，不带 tauri 类型）。
//!
//! 图形版命令（`lifecycle.rs`）和终端桥（`tui_bridge/manage/connect`）都调这里，两边行为一致。
//! 账号作用域守卫由调用方持有；「启用后当场打开常驻窗口」这类窗口动作留在图形版命令壳里。

use super::{emit_registry_changed, registry_error, rpc_error};
use crate::commands::error::{CommandResult, SerializableError, SerializableErrorDetails};
use crate::plugin::layout;
use crate::plugin::window::uninstall_cleanup;
use crate::plugin_worker::grant_suspension as grants;
use crate::state::AppState;
use topbar_conflict::topbar_conflicts;

#[path = "lifecycle/topbar_conflict.rs"]
mod topbar_conflict;

/// 启用时顶部栏分区被别的已启用插件占着；`details.conflicting_plugin_ids` 列出占着的插件。
pub(crate) const PLUGIN_TOPBAR_CONFLICT: &str = "PLUGIN_TOPBAR_CONFLICT";
pub(crate) const PLUGIN_NOT_FOUND: &str = "PLUGIN_NOT_FOUND";
const PLUGIN_BUILTIN_NOT_REMOVABLE: &str = "PLUGIN_BUILTIN_NOT_REMOVABLE";

/// 收尾时广播注册表变更。失败路径也要广播：错误分支会把状态回滚成 `disabled` / `failed`，
/// 前端必须按真实状态重画，而不是停在乐观的中间态。
fn finish(state: &AppState, plugin_id: &str, result: CommandResult<()>) -> CommandResult<()> {
    emit_registry_changed(
        state,
        plugin_id,
        result.as_ref().err().map(|error| error.code.as_str()),
    );
    result
}

fn not_found() -> SerializableError {
    SerializableError::new(PLUGIN_NOT_FOUND, "插件不存在")
}

/// 启用插件。顶部栏分区有冲突且没让替换时回 [`PLUGIN_TOPBAR_CONFLICT`]，什么都不动；
/// `replace_conflicts` 为真时先停用占着分区的插件再启用。
pub(crate) async fn enable(
    state: &AppState,
    plugin_id: &str,
    replace_conflicts: bool,
) -> CommandResult<()> {
    let conflicts = topbar_conflicts(state, plugin_id)?;
    if !conflicts.is_empty() && !replace_conflicts {
        return Err(
            SerializableError::new(PLUGIN_TOPBAR_CONFLICT, "插件顶部栏分区已被占用").with_details(
                SerializableErrorDetails {
                    conflicting_plugin_ids: Some(conflicts),
                    ..Default::default()
                },
            ),
        );
    }
    for conflict in &conflicts {
        disable_steps(state, conflict).await?;
        finish(state, conflict, Ok(()))?;
    }
    let result = enable_steps(state, plugin_id).await;
    if result.is_ok() {
        state.plugin_events.wake();
    }
    finish(state, plugin_id, result)
}

async fn enable_steps(state: &AppState, plugin_id: &str) -> CommandResult<()> {
    // 真正的流程在 `plugin::enable_flow`：远端 agent 经 Security Gateway 走的是同一条。
    crate::plugin::enable_flow::enable(
        crate::plugin::enable_flow::EnableDeps {
            plugin_manager: &state.plugin_manager,
            worker_broker: &state.worker_broker,
            user_root: &state.user_root(),
            sidecar_generation: *state.sidecar_generation.read().await,
        },
        plugin_id,
    )
    .await
}

/// 停用插件。
pub(crate) async fn disable(state: &AppState, plugin_id: &str) -> CommandResult<()> {
    let result = disable_steps(state, plugin_id).await;
    finish(state, plugin_id, result)
}

async fn disable_steps(state: &AppState, plugin_id: &str) -> CommandResult<()> {
    let record = state
        .plugin_manager
        .registry()
        .get(plugin_id)
        .map_err(registry_error)?
        .ok_or_else(not_found)?;
    state
        .plugin_manager
        .registry()
        .set_status(plugin_id, "disabling")
        .map_err(registry_error)?;
    state.plugin_events.revoke_plugin(plugin_id);
    state.plugin_oauth.cancel_plugin(plugin_id).await;
    state
        .worker_broker
        .stop_plugin(plugin_id, &record.manifest.version)
        .await
        .map_err(|error| SerializableError::retryable("PLUGIN_WORKER_STOP_FAILED", error))?;
    state
        .plugin_manager
        .stop(plugin_id)
        .await
        .map_err(rpc_error)?;
    crate::plugin::skill::set_enabled(&state.skills_dir(), plugin_id, false).map_err(|error| {
        SerializableError::retryable("PLUGIN_SKILL_LIFECYCLE_FAILED", error.to_string())
    })?;
    grants::suspend_for_disable(&state.user_root(), plugin_id)?; // 启用时由 enable_flow 恢复
    if let Err(error) = super::sync_plugin_skills(state).await {
        let _ = grants::resume_plugin_grants(&state.user_root(), &record.manifest);
        let _ = state
            .plugin_manager
            .registry()
            .set_status(plugin_id, "enabled");
        let _ = crate::plugin::skill::set_enabled(&state.skills_dir(), plugin_id, true);
        let _ = state.plugin_manager.start(plugin_id).await;
        let _ = state
            .worker_broker
            .start_on_startup(plugin_id, &record.manifest.version)
            .await;
        state.plugin_events.wake();
        let _ = super::sync_plugin_skills(state).await;
        return Err(SerializableError::retryable(
            "PLUGIN_SKILL_LIFECYCLE_FAILED",
            error,
        ));
    }
    // 声明了 AI 运行时的插件被停用时，那个沙箱外的子进程必须跟着停——它不在插件
    // 进程树里，没人替它收尸。
    if let Ok(spec) = crate::ai_runtime::AiRuntimeSpec::from_record(&record) {
        let budget = state.user_config.read().await.ai_runtime_budget_bytes;
        state
            .ai_runtime
            .service(spec)
            .stop(budget)
            .await
            .map_err(|error| SerializableError::retryable("AI_RUNTIME_STOP_FAILED", error))?;
    }
    crate::plugin::window::cleanup::close_for_plugin(plugin_id);
    state.plugin_workspace.revoke_plugin(plugin_id);
    state.plugin_events.revoke_plugin(plugin_id);
    state
        .plugin_manager
        .registry()
        .set_status(plugin_id, "disabled")
        .map_err(registry_error)?;
    Ok(())
}

/// 卸载插件；`purge_data` 为真时连凭据、库行和数据目录一起清。内置插件只能停用。
pub(crate) async fn uninstall(
    state: &AppState,
    plugin_id: &str,
    purge_data: bool,
) -> CommandResult<()> {
    let registry = state.plugin_manager.registry();
    let record = registry
        .get(plugin_id)
        .map_err(registry_error)?
        .ok_or_else(not_found)?;
    // 卸了下次启动会被重新装回来；内置插件只能停用。
    if record.source == crate::plugin::installer::SOURCE_BUILTIN {
        return Err(SerializableError::new(
            PLUGIN_BUILTIN_NOT_REMOVABLE,
            "内置插件不能卸载，可以停用",
        ));
    }
    registry
        .set_status(plugin_id, "uninstalling")
        .map_err(registry_error)?;
    let result = uninstall_steps(state, &record, purge_data).await;
    if result.is_err() {
        let _ = registry.set_status(plugin_id, &record.status);
    }
    finish(state, plugin_id, result)
}

async fn uninstall_steps(
    state: &AppState,
    record: &crate::plugin::registry::PluginRecord,
    purge_data: bool,
) -> CommandResult<()> {
    let plugin_id = &record.plugin_id;
    crate::plugin::window::cleanup::close_for_plugin(plugin_id);
    state.plugin_workspace.revoke_plugin(plugin_id);
    state.plugin_events.revoke_plugin(plugin_id);
    state
        .worker_broker
        .stop_plugin(plugin_id, &record.manifest.version)
        .await
        .map_err(|error| SerializableError::retryable("PLUGIN_WORKER_STOP_FAILED", error))?;
    // 凭据在 Worker 停掉、进行中的 OAuth 授权取消之后删（没人能再写回），并赶在作废授权等
    // 不可回退的步骤之前：删不掉就让这次卸载失败、可重试，授权原样保留（P58 / P68）。
    state.plugin_oauth.cancel_plugin(plugin_id).await;
    crate::plugin::purge_credentials::purge_before_uninstall(state, record, purge_data)?;
    grants::revoke_for_uninstall(&state.user_root(), plugin_id)?;
    state
        .plugin_manager
        .stop(plugin_id)
        .await
        .map_err(rpc_error)?;
    if let Ok(spec) = crate::ai_runtime::AiRuntimeSpec::from_record(record) {
        let budget = state.user_config.read().await.ai_runtime_budget_bytes;
        let service = state.ai_runtime.service(spec);
        if purge_data {
            service.uninstall(budget).await.map_err(|error| {
                SerializableError::retryable("AI_RUNTIME_UNINSTALL_FAILED", error)
            })?;
        } else {
            service
                .stop(budget)
                .await
                .map_err(|error| SerializableError::retryable("AI_RUNTIME_STOP_FAILED", error))?;
        }
    }
    crate::plugin::process::remove_platform_sandbox(plugin_id).map_err(|_| {
        SerializableError::retryable("PLUGIN_UNINSTALL_FAILED", "插件沙箱授权撤销失败")
    })?;
    let skill_removal = crate::plugin::skill::Removal::begin(&state.skills_dir(), plugin_id)
        .map_err(|error| {
            SerializableError::retryable("PLUGIN_UNINSTALL_FAILED", error.to_string())
        })?;
    let package_root = state.plugin_dir().join(plugin_id);
    let package_quarantine = state.plugin_dir().join(format!(".{plugin_id}.uninstall"));
    if package_quarantine.exists() {
        std::fs::remove_dir_all(&package_quarantine).map_err(|_| {
            SerializableError::retryable("PLUGIN_UNINSTALL_FAILED", "插件卸载暂存清理失败")
        })?;
    }
    if package_root.exists() && std::fs::rename(&package_root, &package_quarantine).is_err() {
        skill_removal.rollback();
        return Err(SerializableError::retryable(
            "PLUGIN_UNINSTALL_FAILED",
            "插件包隔离失败",
        ));
    }
    // 保留 registry 墓碑行（status=uninstalled），让生命周期状态可查询；
    // 后续安装同一插件时由 registry upsert 覆盖。
    state
        .plugin_manager
        .registry()
        .tombstone(plugin_id)
        .map_err(registry_error)?;
    if let Err(error) = super::sync_plugin_skills(state).await {
        let registry = state.plugin_manager.registry();
        let _ = registry.upsert(
            &record.manifest,
            &record.source,
            &record.status,
            "",
            &record.permissions,
        );
        let _ = registry
            .restore_workspace_permission_states(&record.plugin_id, &record.workspace_permissions);
        if package_quarantine.exists() {
            let _ = std::fs::rename(&package_quarantine, &package_root);
        }
        skill_removal.rollback();
        let _ = super::sync_plugin_skills(state).await;
        return Err(SerializableError::retryable(
            "PLUGIN_SKILL_LIFECYCLE_FAILED",
            error,
        ));
    }
    if let Err(error) = skill_removal.commit() {
        tracing::warn!(plugin_id, message = %error, "plugin skill quarantine cleanup failed");
    }
    if package_quarantine.exists() {
        if let Err(error) = std::fs::remove_dir_all(&package_quarantine) {
            tracing::warn!(plugin_id, message = %error, "plugin package quarantine cleanup failed");
        }
    }
    uninstall_cleanup::forget_uninstalled(state, record).await;
    if purge_data {
        let mut conn = crate::storage::db::user_schema::open_user_db(&state.user_root())
            .map_err(registry_error)?;
        crate::plugin::purge_data::purge_plugin_storage_rows(&mut conn, plugin_id)
            .map_err(registry_error)?;
        let data = layout::plugin_data_dir(&state.plugin_data_dir(), plugin_id)
            .map_err(|_| SerializableError::new("PLUGIN_UNINSTALL_FAILED", "插件数据目录无效"))?;
        crate::plugin::purge_data::purge_plugin_data_dir(&data).map_err(|_| {
            SerializableError::retryable("PLUGIN_UNINSTALL_FAILED", "插件数据删除失败")
        })?;
        // macOS：网页窗口的登录态在 WebKit 的持久 store 里，不在上面的目录中（保护清单 §88）。
        #[cfg(all(target_os = "macos", feature = "gui"))]
        if let Ok(web) = layout::plugin_web_data_dir(&state.plugin_data_dir(), plugin_id) {
            crate::plugin::window::web::platform_macos::forget_store(&web);
        }
    }
    Ok(())
}
