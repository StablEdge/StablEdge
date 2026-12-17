//! broker 的工作室预览分支：保留 id（`layout::STUDIO_PREVIEW_PLUGIN_ID`）的 Worker 调用
//! 只认宿主内存登记（`PreviewBinding`），不读注册表、`plugin_worker_grant`，也不用正式插件
//! 的已安装包目录，所以借不到本机同 id 正式插件的 Worker、授权和代码。
//!
//! - 带 `service_id` 的调用走 [`studio_preview_denied`]（预览不提供全局服务）；
//! - 只接受界面发起（`origin=surface`）、且 `workspace_instance_id` 是有效预览会话的调用；
//! - 调用方版本必须等于预览包的真实版本；Worker 声明与包目录取自登记；
//! - sandbox 与 trusted 都按沙箱拉起，trusted 不比沙箱多任何能力；unrestricted 只在登记里
//!   勾了本电脑模式时放行，没勾就拒绝，不降级成沙箱运行。

use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin::manifest::PluginWorkerIsolation;
use crate::plugin::workspace::PreviewBinding;

// 没有有效预览、实例 id 不属于预览、版本或 Worker 对不上：与正式插件声明不符时同一个码。
use super::super::codes::{
    PLUGIN_WORKER_BINDING_INVALID, PLUGIN_WORKER_HOST_ONLY_METHOD, PLUGIN_WORKER_V3_REQUIRED,
};
use super::super::types::{WorkerCallerOrigin, WorkerExecutionPolicy, WorkerInvokeRequest};
use super::service_policy::{runtime_service_policy, studio_preview_denied};
use super::validation::{WorkerSpec, ISOLATION_DEV_UNRESTRICTED, ISOLATION_SANDBOXED_PLUGIN};
use super::HostWorkerBroker;

/// Worker 只在 v3 manifest 里声明。
const WORKER_MANIFEST_SCHEMA_VERSION: u32 = 3;

/// 调用方是否是工作室预览（保留 id）。只有它走本文件的分支，正式插件的判断一处不变。
pub(super) fn is_studio_preview(request: &WorkerInvokeRequest) -> bool {
    request.caller.plugin_id == STUDIO_PREVIEW_PLUGIN_ID
}

fn isolation_name(isolation: &PluginWorkerIsolation) -> &'static str {
    match isolation {
        PluginWorkerIsolation::SandboxedPlugin => ISOLATION_SANDBOXED_PLUGIN,
        PluginWorkerIsolation::DevUnrestricted => ISOLATION_DEV_UNRESTRICTED,
    }
}

impl HostWorkerBroker {
    /// 本次预览调用对应的有效登记。判定顺序：带 service_id → 来源 → 登记 → 版本。
    fn preview_binding(
        &self,
        request: &WorkerInvokeRequest,
    ) -> Result<Arc<PreviewBinding>, String> {
        if request.service_id.is_some() || request.caller.origin != WorkerCallerOrigin::Surface {
            return Err(studio_preview_denied());
        }
        let binding = request
            .caller
            .workspace_instance_id
            .as_deref()
            .and_then(|instance_id| {
                self.global
                    .workspace()
                    .preview_binding_for_instance(instance_id)
            })
            .ok_or_else(|| PLUGIN_WORKER_BINDING_INVALID.to_owned())?;
        if binding.manifest().version != request.caller.plugin_version {
            return Err(PLUGIN_WORKER_BINDING_INVALID.to_owned());
        }
        Ok(binding)
    }

    /// `validate_declaration` 的预览版本：Worker 声明取自登记里预览包的 manifest。
    pub(super) fn validate_preview_declaration(
        &self,
        request: &WorkerInvokeRequest,
    ) -> Result<WorkerSpec, String> {
        let binding = self.preview_binding(request)?;
        let manifest = binding.manifest();
        if manifest.schema_version != WORKER_MANIFEST_SCHEMA_VERSION {
            return Err(PLUGIN_WORKER_V3_REQUIRED.to_owned());
        }
        let worker = manifest
            .workers
            .iter()
            .find(|worker| worker.id == request.caller.worker_id)
            .ok_or_else(|| PLUGIN_WORKER_BINDING_INVALID.to_owned())?;
        // 预览只接受界面发起，宿主专用方法一律拒绝。
        if worker.is_host_only_method(&request.method) {
            return Err(PLUGIN_WORKER_HOST_ONLY_METHOD.to_owned());
        }
        Ok(WorkerSpec {
            entrypoint: worker.entrypoint.clone(),
            isolation: isolation_name(&worker.isolation).to_owned(),
            memory_mb: worker.resource_limits.memory_mb,
            cpu_percent: worker.resource_limits.cpu_percent,
            // sandbox / trusted → sandbox；unrestricted 原样，是否放行由 `preview_policy_granted` 定。
            policy: runtime_service_policy(request.policy),
        })
    }

    /// `policy_granted` 的预览版本：sandbox / trusted 按沙箱跑、不需要授权；
    /// unrestricted 只看登记里该 Worker 是否勾了本电脑模式，不读 `plugin_worker_grant`。
    pub(super) fn preview_policy_granted(
        &self,
        request: &WorkerInvokeRequest,
    ) -> Result<bool, String> {
        let binding = self.preview_binding(request)?;
        Ok(match request.policy {
            WorkerExecutionPolicy::Sandbox | WorkerExecutionPolicy::Trusted => true,
            WorkerExecutionPolicy::Unrestricted => {
                binding.local_mode_enabled(&request.caller.worker_id)
            }
        })
    }

    /// Worker 代码所在目录：预览取登记里的解包目录，正式插件取已安装版本目录。
    pub(super) fn worker_package_root(
        &self,
        request: &WorkerInvokeRequest,
        user_root: &Path,
    ) -> Result<PathBuf, String> {
        if is_studio_preview(request) {
            return self
                .preview_binding(request)
                .map(|binding| binding.package_root().to_path_buf());
        }
        crate::plugin::layout::package_version_dir(
            &user_root.join(crate::state::paths::PLUGIN),
            &request.caller.plugin_id,
            &request.caller.plugin_version,
        )
        .map_err(str::to_owned)
    }
}

#[cfg(test)]
#[path = "preview_audit_tests.rs"]
mod audit_tests;
#[cfg(test)]
#[path = "preview_reject_tests.rs"]
mod reject_tests;
#[cfg(test)]
#[path = "preview_tests.rs"]
mod tests;
