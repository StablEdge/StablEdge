use crate::plugin::builtin::{self, BuiltinRoots};
use crate::state::AppState;

/// 启动和切换账号后的插件收尾：同步内置插件，再清扫上次异常退出残留的工作室预览
/// （保留 id 的库行、锚点行、数据目录与预览缓存）。两步失败都只记日志。
pub(crate) async fn sync_builtin_and_sweep_preview(state: &AppState) {
    sync_builtin_plugins(state).await;
    crate::plugin_studio::sweep_residue(
        &state.plugin_studio,
        &state.user_root(),
        &state.plugin_workspace.preview_data_root(),
    )
    .await;
}

/// 切换账号时当场清掉旧账号的工作室预览数据（库行、锚点行、数据目录与预览缓存）。
///
/// 必须在 `account_scope.replace` 发布新作用域之前调用，此时 `state.user_root()` 与
/// `preview_data_root()` 取到的才是旧账号目录。残留清理失败不阻断切换：只记 error 日志，
/// 并在旧账号 `cache/` 下留残留标记，由它下次登录时的清扫兜底；只有预览没停掉才返回
/// `Some(错误)`，由调用方让切换失败。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) async fn purge_preview_for_account_switch(state: &AppState) -> Option<String> {
    let (old_user_root, old_preview_data) = (
        state.user_root(),
        state.plugin_workspace.preview_data_root(),
    );
    let purge = state
        .plugin_studio
        .purge_for_account_switch(&old_user_root, &old_preview_data)
        .await;
    if let Some(error) = &purge.residue_error {
        tracing::error!(
            error = %error,
            failed_steps = ?purge.failed_steps,
            "plugin_studio.account_switch_purge_failed"
        );
    }
    purge.active_preview_error()
}

/// 把安装包随附的内置插件同步进当前账号。启动和切换账号后各跑一次，失败只记日志。
pub(crate) async fn sync_builtin_plugins(state: &AppState) {
    let plugin_root = state.plugin_dir();
    let data_root = state.plugin_data_dir();
    let skills_dir = state.skills_dir();
    let first_installs =
        not_yet_installed(state, crate::flavor::BUILTIN_PLUGINS_ENABLED_ON_INSTALL);
    let changed = builtin::sync(
        &state.resource_dir,
        &BuiltinRoots {
            registry: state.plugin_manager.registry(),
            plugin_root: &plugin_root,
            data_root: &data_root,
            skills_dir: &skills_dir,
        },
    );
    for plugin_id in &changed {
        tracing::info!(plugin_id = %plugin_id, "builtin plugin installed");
        crate::plugin::window::cleanup::close_for_plugin(plugin_id);
        state.plugin_workspace.revoke_plugin(plugin_id);
        state
            .worker_broker
            .stop_plugin_workers_after_install(plugin_id)
            .await;
        super::emit_registry_changed(state, plugin_id, None);
    }
    if !changed.is_empty() {
        if let Err(error) = super::sync_plugin_skills(state).await {
            tracing::warn!(message = %error, "plugin skill reload after builtin sync will be retried");
        }
    }
    for plugin_id in first_installs.iter().filter(|id| changed.contains(id)) {
        // 只启用，不授执行策略；失败只记日志，用户仍可在插件页手动启用。
        match super::lifecycle_core::enable(state, plugin_id, false).await {
            Ok(()) => {
                tracing::info!(plugin_id = %plugin_id, "builtin plugin enabled on first install")
            }
            Err(error) => tracing::warn!(
                plugin_id = %plugin_id,
                code = %error.code,
                "builtin plugin enable on first install failed"
            ),
        }
    }
}

/// 注册表里一行都没有的（从没装过）才算首次安装；卸载留下的墓碑、用户停用过的都不算。
/// 读注册表失败时当作已装，宁可不自动启用。
fn not_yet_installed(state: &AppState, plugin_ids: &[&str]) -> Vec<String> {
    let registry = state.plugin_manager.registry();
    plugin_ids
        .iter()
        .filter(|id| matches!(registry.get(id), Ok(None)))
        .map(|id| (*id).to_owned())
        .collect()
}
