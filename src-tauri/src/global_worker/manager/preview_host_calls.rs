//! Worker 经宿主分发（`host_calls.rs`）发起的宿主调用的工作室预览分支。
//!
//! 保留 id（`layout::STUDIO_PREVIEW_PLUGIN_ID`）的 Worker 权限只认宿主内存登记
//! （`PreviewBinding`），不读 `plugin_worker_grant` 与注册表，所以本机同 id 正式插件、乃至
//! 保留 id 名下残留的授权行对预览都不生效；预览结束（登记作废或会话关闭）后一律拒绝。
//! `host.schedule.*` 在预览里一律拒绝（Q-56：预览不支持定时触发）。正式插件原样走
//! `host_calls::worker_permission_granted` 与调度器，判断一处不变。

use std::path::Path;
use std::sync::Arc;

use serde_json::Value;

use crate::plugin::host_permissions::is_worker_grantable_permission;
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin::manifest::PluginManifest;
use crate::plugin::workspace::PreviewBinding;
use crate::plugin_worker::broker::service_policy::deny_studio_preview;
use crate::plugin_worker::types::WorkerCaller;

use super::GlobalWorkerManager;

/// Worker 宿主调用的权限入口：预览按登记判定，正式插件原样查授权表。
pub(super) fn permission_granted(
    manager: &GlobalWorkerManager,
    caller: &WorkerCaller,
    permission: &str,
) -> Result<bool, String> {
    if caller.plugin_id != STUDIO_PREVIEW_PLUGIN_ID {
        return super::host_calls::worker_permission_granted(manager, caller, permission);
    }
    Ok(preview_binding(manager, caller).is_some_and(|binding| {
        is_worker_grantable_permission(permission)
            && declared_for_worker(binding.manifest(), &caller.worker_id, permission)
            && binding.allows(permission)
    }))
}

/// 调用方对应的有效预览登记：带实例 id 时按实例取，不带时取当前预览；调用方版本必须
/// 等于预览包的真实版本，与 broker 拉起预览 Worker 时的核对一致。
fn preview_binding(
    manager: &GlobalWorkerManager,
    caller: &WorkerCaller,
) -> Option<Arc<PreviewBinding>> {
    let workspace = manager.workspace();
    let binding = match caller.workspace_instance_id.as_deref() {
        Some(instance_id) => workspace.preview_binding_for_instance(instance_id),
        None => workspace.current_preview_binding(),
    }?;
    (binding.manifest().version == caller.plugin_version).then_some(binding)
}

/// 预览包 manifest 把该权限声明给了这个 Worker；只声明给界面或别的 Worker 的不算，
/// 与正式路径「授权行按 Worker 记」一致。
fn declared_for_worker(manifest: &PluginManifest, worker_id: &str, permission: &str) -> bool {
    manifest
        .requested_permissions
        .iter()
        .any(|request| request.worker == worker_id && request.permission == permission)
}

/// `host.schedule.upsert`：预览拒绝，正式插件交给调度器。
pub(super) fn schedule_upsert(
    user_root: &Path,
    caller: &WorkerCaller,
    params: &Value,
) -> Result<Value, String> {
    deny_studio_preview(caller)?;
    crate::plugin_scheduler::upsert_from_worker(user_root, caller, params)
}

/// `host.schedule.remove`：预览拒绝，正式插件交给调度器。
pub(super) fn schedule_remove(
    user_root: &Path,
    caller: &WorkerCaller,
    params: &Value,
) -> Result<Value, String> {
    deny_studio_preview(caller)?;
    crate::plugin_scheduler::remove_from_worker(user_root, caller, params)
}

/// `host.schedule.pause`：预览拒绝，正式插件交给调度器。
pub(super) fn schedule_pause(
    user_root: &Path,
    caller: &WorkerCaller,
    params: &Value,
) -> Result<Value, String> {
    deny_studio_preview(caller)?;
    crate::plugin_scheduler::pause_from_worker(user_root, caller, params)
}

#[cfg(test)]
#[path = "preview_host_calls_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "preview_host_calls_deny_tests.rs"]
mod deny_tests;
