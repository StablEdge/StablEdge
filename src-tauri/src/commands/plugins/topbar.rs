use crate::commands::error::{CommandResult, SerializableError};
use crate::plugin::manifest::PluginWorkerManifest;
use crate::plugin::workspace::{PluginTopbarSurfaceOpenRequest, PluginTopbarSurfaceSession};
use crate::plugin_worker::policy::worker_execution_policy;
use crate::plugin_worker::types::{WorkerCaller, WorkerExecutionPolicy, WorkerInvokeRequest};
use crate::state::AppState;
use serde::{Deserialize, Serialize};
#[cfg(feature = "gui")]
use tauri::State;

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginTopbarTone {
    Neutral,
    Info,
    Success,
    Warning,
    Danger,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginTopbarSnapshot {
    pub text: String,
    #[serde(default)]
    pub tooltip: Option<String>,
    #[serde(default)]
    pub tone: Option<PluginTopbarTone>,
}

fn topbar_error(code: &str, message: impl Into<String>) -> SerializableError {
    SerializableError::new(code, message.into())
}

/// 与定时触发、事件通道同一推导；放宽档的授权由 broker 检查。Worker 未声明时取
/// sandbox，由 broker 的声明校验拒绝。示例卡（`starter.rs`）的宿主调用同样用它；
/// 卡片 Worker 的启动参数测试（`plugin/process/windows_options_tests.rs`）也从这里取档位。
pub(crate) fn topbar_worker_policy(
    workers: &[PluginWorkerManifest],
    worker_id: &str,
) -> WorkerExecutionPolicy {
    workers
        .iter()
        .find(|worker| worker.id == worker_id)
        .map(worker_execution_policy)
        .unwrap_or(WorkerExecutionPolicy::Sandbox)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_topbar_surface_open(
    state: State<'_, AppState>,
    request: PluginTopbarSurfaceOpenRequest,
) -> CommandResult<PluginTopbarSurfaceSession> {
    state
        .plugin_workspace
        .open_topbar_surface(request, state.plugin_ui_port)
        .map_err(|error| topbar_error("PLUGIN_TOPBAR_SURFACE_OPEN_FAILED", error.to_string()))
}

/// 调用签名清单指定的顶部栏状态提供者。前端只提交 plugin/item 身份；
/// worker、method、超时和空参数均由宿主从已验签 manifest 推导，不能伪造。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_topbar_snapshot(
    state: State<'_, AppState>,
    plugin_id: String,
    item_id: String,
) -> CommandResult<PluginTopbarSnapshot> {
    let record = state
        .plugin_manager
        .registry()
        .get(&plugin_id)
        .map_err(super::registry_error)?
        .filter(|record| record.status == "enabled")
        .ok_or_else(|| topbar_error("PLUGIN_TOPBAR_UNAVAILABLE", "plugin is not enabled"))?;
    let item = record
        .manifest
        .contributions
        .as_ref()
        .and_then(|contributions| {
            contributions
                .topbar_items
                .iter()
                .find(|item| item.id == item_id)
        })
        .ok_or_else(|| topbar_error("PLUGIN_TOPBAR_UNAVAILABLE", "topbar item is unavailable"))?;
    let (Some(worker_id), Some(method)) = (item.worker.as_deref(), item.method.as_deref()) else {
        return Ok(PluginTopbarSnapshot {
            text: item.label.clone(),
            tooltip: item.tooltip.clone(),
            tone: None,
        });
    };

    let policy = topbar_worker_policy(&record.manifest.workers, worker_id);
    let result = state
        .worker_broker
        .invoke(WorkerInvokeRequest {
            client_request_id: None,
            caller: WorkerCaller {
                plugin_id: record.plugin_id.clone(),
                plugin_version: record.version.clone(),
                worker_id: worker_id.to_string(),
                worker_instance_id: format!("topbar:{}", item.id),
                workspace_id: None,
                workspace_instance_id: None,
                snapshot_version: None,
                skill_name: None,
                thread_id: None,
                stream_id: None,
                user_id: Some(state.user_id().to_owned()),
                origin: crate::plugin_worker::types::WorkerCallerOrigin::Surface,
            },
            service_id: None,
            method: method.to_string(),
            params_json: "{}".to_string(),
            policy,
            timeout_ms: Some(3_000),
        })
        .await
        .map_err(|error| {
            topbar_error(
                "PLUGIN_TOPBAR_PROVIDER_FAILED",
                format!("topbar provider failed: {error}"),
            )
        })?;
    let snapshot: PluginTopbarSnapshot =
        serde_json::from_str(&result.result_json).map_err(|_| {
            topbar_error(
                "PLUGIN_TOPBAR_RESPONSE_INVALID",
                "topbar provider returned an invalid response",
            )
        })?;
    if snapshot.text.trim().is_empty()
        || snapshot.text.chars().count() > 32
        || snapshot
            .tooltip
            .as_ref()
            .is_some_and(|value| value.trim().is_empty() || value.chars().count() > 160)
    {
        return Err(topbar_error(
            "PLUGIN_TOPBAR_RESPONSE_INVALID",
            "topbar provider response exceeds display limits",
        ));
    }
    Ok(snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin::manifest::{PluginWorkerExecutionPolicy, PluginWorkerIsolation};
    use crate::plugin_worker::policy::tests::worker;

    const WORKER_ID: &str = "main";
    const MISSING_WORKER_ID: &str = "missing";

    #[test]
    fn dev_unrestricted_topbar_worker_is_invoked_as_unrestricted() {
        let workers = [worker(
            PluginWorkerIsolation::DevUnrestricted,
            PluginWorkerExecutionPolicy::Sandbox,
        )];
        assert_eq!(
            topbar_worker_policy(&workers, WORKER_ID),
            WorkerExecutionPolicy::Unrestricted
        );
    }

    #[test]
    fn topbar_worker_keeps_declared_policy_and_falls_back_to_sandbox() {
        let workers = [worker(
            PluginWorkerIsolation::SandboxedPlugin,
            PluginWorkerExecutionPolicy::Trusted,
        )];
        assert_eq!(
            topbar_worker_policy(&workers, WORKER_ID),
            WorkerExecutionPolicy::Trusted
        );
        assert_eq!(
            topbar_worker_policy(&workers, MISSING_WORKER_ID),
            WorkerExecutionPolicy::Sandbox
        );
    }

    #[test]
    fn snapshot_rejects_unknown_fields_and_accepts_bounded_payload() {
        let valid: PluginTopbarSnapshot =
            serde_json::from_str(r#"{"text":"CPU 18%","tone":"info"}"#).unwrap();
        assert_eq!(valid.text, "CPU 18%");
        assert_eq!(valid.tone, Some(PluginTopbarTone::Info));
        assert!(serde_json::from_str::<PluginTopbarSnapshot>(
            r#"{"text":"CPU 18%","html":"<script>"}"#
        )
        .is_err());
    }
}
