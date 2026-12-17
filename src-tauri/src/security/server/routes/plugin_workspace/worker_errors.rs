use axum::{http::StatusCode, Json};
use serde::Deserialize;

use super::action_error::WorkspaceActionError;
use crate::plugin_worker::audit::list_recent_failures;
use crate::security::server::SecurityState;

/// `worker_errors`：只读查看绑定插件最近失败的 Worker 调用。界面绑定带齐四个字段；
/// activation 绑定（插件命令触发、无界面）只带 `plugin_id`。
#[derive(Debug, Deserialize)]
pub(crate) struct WorkerErrorsRequest {
    pub(super) plugin_id: String,
    #[serde(default)]
    pub(super) instance_id: Option<String>,
    #[serde(default)]
    pub(super) workspace_id: Option<String>,
    #[serde(default)]
    pub(super) snapshot_version: Option<u64>,
    #[serde(default)]
    pub(super) skill_name: Option<String>,
    #[serde(default)]
    pub(super) limit: Option<u32>,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum WorkerErrorsBinding<'a> {
    Surface {
        instance_id: &'a str,
        workspace_id: &'a str,
        snapshot_version: u64,
        skill_name: &'a str,
    },
    Activation,
}

/// 四个界面字段要么全给、要么全不给；只给一部分说明调用方拼错了绑定，按坏请求拒绝，
/// 不降级成 activation，免得残缺的界面绑定绕过校验。
pub(super) fn classify_binding(
    request: &WorkerErrorsRequest,
) -> Result<WorkerErrorsBinding<'_>, StatusCode> {
    if request.plugin_id.trim().is_empty() {
        return Err(StatusCode::BAD_REQUEST);
    }
    match (
        request.instance_id.as_deref(),
        request.workspace_id.as_deref(),
        request.snapshot_version,
        request.skill_name.as_deref(),
    ) {
        (Some(instance_id), Some(workspace_id), Some(snapshot_version), Some(skill_name)) => {
            Ok(WorkerErrorsBinding::Surface {
                instance_id,
                workspace_id,
                snapshot_version,
                skill_name,
            })
        }
        (None, None, None, None) => Ok(WorkerErrorsBinding::Activation),
        _ => Err(StatusCode::BAD_REQUEST),
    }
}

/// 读审计表里该插件 `status=failed` 的行。原始错误串原样回给 sidecar，由它脱敏摘要后
/// 才进模型上下文；这里不过 exec_cap / indirect_gate——只读元数据，不触发任何执行。
pub(super) async fn read(
    state: &SecurityState,
    request: WorkerErrorsRequest,
) -> Result<Json<serde_json::Value>, WorkspaceActionError> {
    match classify_binding(&request)? {
        WorkerErrorsBinding::Surface {
            instance_id,
            workspace_id,
            snapshot_version,
            skill_name,
        } => state
            .plugin_workspace
            .validate_agent_binding(
                instance_id,
                &request.plugin_id,
                workspace_id,
                snapshot_version,
                skill_name,
            )
            .map_err(WorkspaceActionError::from_workspace)?,
        // 与 plugin_worker::invoke 对 activation 调用的信任依据一致：/secure 只认 sidecar 的
        // 安全令牌，plugin_id 来自宿主下发的 activation 绑定、模型改不了；且只读本插件的行。
        WorkerErrorsBinding::Activation => {}
    }
    let user_root = state.worker_broker.user_root();
    let plugin_id = request.plugin_id.clone();
    let limit = request.limit;
    let errors =
        tokio::task::spawn_blocking(move || list_recent_failures(&user_root, &plugin_id, limit))
            .await
            .map_err(|error| {
                tracing::warn!(
                    event = "plugin_worker_errors_read_failed",
                    plugin_id = %request.plugin_id,
                    error = %error,
                    "plugin worker failure audit task join failed"
                );
                StatusCode::INTERNAL_SERVER_ERROR
            })?
            .map_err(|error| {
                tracing::warn!(
                    event = "plugin_worker_errors_read_failed",
                    plugin_id = %request.plugin_id,
                    error = %error,
                    "plugin worker failure audit query failed"
                );
                StatusCode::INTERNAL_SERVER_ERROR
            })?;
    tracing::info!(
        event = "plugin_worker_errors_read",
        plugin_id = %request.plugin_id,
        count = errors.len(),
        "plugin worker failure audit read"
    );
    Ok(Json(serde_json::json!({ "errors": errors })))
}

#[cfg(test)]
#[path = "worker_errors_tests.rs"]
mod tests;
