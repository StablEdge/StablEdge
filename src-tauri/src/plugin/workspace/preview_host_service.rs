//! 工作室预览界面发起的宿主服务（`plugin_host_service_invoke` 的预览分支）只认宿主内存登记：
//! 必须带实例 id 且是一个有效的预览会话；声明取自登记里预览包的 manifest（`worker: "host"`）；
//! 授权只看登记，不读注册表与 `plugin_worker_grant`，所以本机同 id 正式插件的宿主授权对预览
//! 不生效，`net.local` 也只看登记。这里只做判定，采样与联网由命令层复用正式路径的实现。

use crate::commands::error::SerializableError;
use crate::plugin::host_net::{self, NetTargetPolicy};
use crate::plugin::host_permissions::{
    declaration, HOST_PERMISSION_NET_FETCH, HOST_PERMISSION_NET_LOCAL,
    HOST_PERMISSION_SYSTEM_METRICS_READ,
};
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;

use super::{PluginWorkspaceService, PreviewBinding};

// 与正式路径（`commands/system_metrics.rs`）同一组错误码与服务名，预览不新增码。
use crate::plugin::codes::{
    PLUGIN_HOST_SERVICE_DENIED, PLUGIN_HOST_SERVICE_NOT_FOUND, SYSTEM_METRICS_METHOD_SAMPLE,
    SYSTEM_METRICS_SERVICE_ID,
};
const INSTANCE_REQUIRED: &str = "studio preview host services require the preview instance";
const NOT_A_LIVE_PREVIEW: &str = "instance is not an active studio preview";
const NOT_GRANTED: &str = "is not granted to the studio preview";
const SERVICE_UNAVAILABLE: &str = "host service or method is not available";

/// 判定通过后要执行的宿主服务。
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum PreviewHostCall {
    SystemMetricsSample,
    /// `instance_id` 是本次预览会话，blob 型响应导入到它名下；`policy` 按登记里的 `net.local`。
    NetFetch {
        instance_id: String,
        policy: NetTargetPolicy,
    },
}

impl PluginWorkspaceService {
    /// 这次宿主服务调用是否走预览分支：调用方自称保留 id，或带的实例 id 是预览会话（不论是否
    /// 已过期或作废）。后者让预览界面冒用真实 id 也借不到同 id 正式插件的宿主授权。
    /// 会话表读不到时按预览处理：预览分支查不到登记只会拒绝，不会放宽。
    pub(crate) fn routes_to_studio_preview(
        &self,
        plugin_id: &str,
        instance_id: Option<&str>,
    ) -> bool {
        if plugin_id == STUDIO_PREVIEW_PLUGIN_ID {
            return true;
        }
        let Some(instance_id) = instance_id else {
            return false;
        };
        let Ok(sessions) = self.sessions.read() else {
            return true;
        };
        sessions.values().any(|record| {
            record.instance_id == instance_id
                && (record.preview_source.is_some() || record.plugin_id == STUDIO_PREVIEW_PLUGIN_ID)
        })
    }

    /// 预览界面调宿主服务的判定。顺序：实例 id → 有效预览登记 → 服务 / 方法 → 声明与授权。
    pub(crate) fn authorize_preview_host_service(
        &self,
        instance_id: Option<&str>,
        service_id: &str,
        method: &str,
    ) -> Result<PreviewHostCall, SerializableError> {
        let instance_id = instance_id.ok_or_else(|| denied(INSTANCE_REQUIRED))?;
        let binding = self
            .preview_binding_for_instance(instance_id)
            .ok_or_else(|| denied(NOT_A_LIVE_PREVIEW))?;
        let permission = match (service_id, method) {
            (SYSTEM_METRICS_SERVICE_ID, SYSTEM_METRICS_METHOD_SAMPLE) => {
                HOST_PERMISSION_SYSTEM_METRICS_READ
            }
            (host_net::SERVICE_ID, host_net::METHOD_FETCH) => HOST_PERMISSION_NET_FETCH,
            _ => return Err(not_found()),
        };
        if !host_granted(&binding, permission) {
            return Err(denied(format!("{permission} {NOT_GRANTED}")));
        }
        if permission == HOST_PERMISSION_SYSTEM_METRICS_READ {
            return Ok(PreviewHostCall::SystemMetricsSample);
        }
        let allow_local = host_granted(&binding, HOST_PERMISSION_NET_LOCAL);
        Ok(PreviewHostCall::NetFetch {
            instance_id: instance_id.to_owned(),
            policy: NetTargetPolicy::from_local_grant(allow_local),
        })
    }
}

/// 预览包 manifest 以 `worker: "host"` 声明了该权限，且登记里已授予。只声明给 Worker 的
/// 权限不开放给界面，与正式路径一致。
fn host_granted(binding: &PreviewBinding, permission: &str) -> bool {
    declaration(binding.manifest(), permission).is_some() && binding.allows(permission)
}

fn denied(message: impl Into<String>) -> SerializableError {
    SerializableError::new(PLUGIN_HOST_SERVICE_DENIED, message)
}

fn not_found() -> SerializableError {
    SerializableError::new(PLUGIN_HOST_SERVICE_NOT_FOUND, SERVICE_UNAVAILABLE)
}

#[cfg(test)]
#[path = "preview_host_service_tests.rs"]
mod tests;
