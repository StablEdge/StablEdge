use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};

use crate::global_worker::codes::PLUGIN_WORKER_REMOTE_ERROR;
use crate::issues::indirect_gate::{self, IndirectAction};
use crate::plugin::manifest::PluginManifest;
use crate::plugin_worker::codes::PLUGIN_WORKER_HOST_ONLY_METHOD as HOST_ONLY_METHOD;
use crate::plugin_worker::control::PluginControlState;
use crate::plugin_worker::policy::worker_execution_policy;
use crate::plugin_worker::types::{
    WorkerCaller, WorkerCallerOrigin, WorkerExecutionPolicy, WorkerInvokeRequest,
};
use crate::security::server::{auth, SecurityState};
use crate::storage::db::user_schema::open_user_db;
use std::path::{Path, PathBuf};

/// Agent 网关的请求体：字段与 [`WorkerInvokeRequest`] 一一对应，只有 `policy` 可缺省。
/// 缺省或 `null` 时由 [`AgentWorkerInvokeRequest::into_request`] 按插件声明推导。
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AgentWorkerInvokeRequest {
    client_request_id: Option<String>,
    caller: WorkerCaller,
    service_id: Option<String>,
    method: String,
    params_json: String,
    #[serde(default)]
    policy: Option<WorkerExecutionPolicy>,
    timeout_ms: Option<u64>,
}

impl AgentWorkerInvokeRequest {
    /// 显式传了 policy 的原样保留；缺省时按目标 Worker 的 manifest 调
    /// [`worker_execution_policy`]，与定时触发、顶栏、事件通道同一推导。只推导不授权：
    /// broker 照常 `policy_granted` + `authorize_policy`，未授权的放宽档仍被拒。
    /// 带 `service_id` 时不按调用方推导（缺省按 sandbox 请求），生效档由服务自己的声明决定，
    /// 见 `plugin_worker::broker::service_policy`。
    fn into_request(self, user_root: &Path) -> WorkerInvokeRequest {
        let policy = self.policy.unwrap_or_else(|| {
            if self.service_id.is_some() {
                WorkerExecutionPolicy::Sandbox
            } else {
                declared_policy(user_root, &self.caller)
            }
        });
        WorkerInvokeRequest {
            client_request_id: self.client_request_id,
            caller: self.caller,
            service_id: self.service_id,
            method: self.method,
            params_json: self.params_json,
            policy,
            timeout_ms: self.timeout_ms,
        }
    }
}

/// 插件未启用、manifest 无法解析或 Worker 未声明时取 sandbox（只会收紧），
/// 由 broker 的声明校验拒绝并照常写审计。
fn declared_policy(user_root: &Path, caller: &WorkerCaller) -> WorkerExecutionPolicy {
    open_user_db(user_root)
        .ok()
        .and_then(|conn| {
            conn.query_row(
                "SELECT manifest_json FROM plugin_registry
                 WHERE plugin_id=?1 AND version=?2 AND status='enabled'",
                rusqlite::params![caller.plugin_id, caller.plugin_version],
                |row| row.get::<_, String>(0),
            )
            .ok()
        })
        .and_then(|raw| serde_json::from_str::<PluginManifest>(&raw).ok())
        .and_then(|manifest| {
            manifest
                .workers
                .iter()
                .find(|worker| worker.id == caller.worker_id)
                .map(worker_execution_policy)
        })
        .unwrap_or(WorkerExecutionPolicy::Sandbox)
}

pub(crate) async fn invoke(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(body): Json<AgentWorkerInvokeRequest>,
) -> Result<Json<serde_json::Value>, Response> {
    if !auth::token_matches(auth::supplied_token(&headers), &state.security_token) {
        return Err(StatusCode::UNAUTHORIZED.into_response());
    }
    let mut request = body.into_request(&state.user_root());
    stamp_agent_origin(&mut request);
    issue_gate(state.user_root(), request.caller.thread_id.clone()).await?;
    if let (Some(workspace_id), Some(instance_id), Some(snapshot_version), Some(skill_name)) = (
        request.caller.workspace_id.as_deref(),
        request.caller.workspace_instance_id.as_deref(),
        request.caller.snapshot_version,
        request.caller.skill_name.as_deref(),
    ) {
        state
            .plugin_workspace
            .validate_agent_binding(
                instance_id,
                &request.caller.plugin_id,
                workspace_id,
                snapshot_version,
                skill_name,
            )
            .map_err(|_| worker_error("PLUGIN_WORKER_BINDING_DENIED".to_owned()))?;
    }
    let control = state.worker_broker.control();
    let (caller, policy) = (request.caller.clone(), request.policy);
    if request.service_id.is_none() {
        // Q319：登记本轮调用过的插件 Worker；调用失败也登记（插件可能已经亮起覆盖层）。
        control.turns.record(&caller, policy);
    }
    let mut result = state
        .worker_broker
        .invoke(request)
        .await
        .map_err(worker_error)?;
    result.result_json = intercept_paused_output(control, &caller, policy, &result.result_json);
    serde_json::to_value(result)
        .map(Json)
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

/// Q312 乙：pc.* 暂停结果里的 resume_token 换成宿主 card_id，模型与落库只见 card_id。
/// 非 JSON 的 output 原样返回（不可能带 control）。
fn intercept_paused_output(
    control: &PluginControlState,
    caller: &WorkerCaller,
    policy: WorkerExecutionPolicy,
    result_json: &str,
) -> String {
    match serde_json::from_str::<serde_json::Value>(result_json) {
        Ok(output) => control
            .cards
            .intercept_paused(caller, policy, output)
            .to_string(),
        Err(_) => result_json.to_owned(),
    }
}

/// Agent（sidecar）入口：来源由宿主写死，模型 / sidecar 传什么都不算数。
fn stamp_agent_origin(request: &mut WorkerInvokeRequest) {
    request.caller.origin = WorkerCallerOrigin::Agent;
}

/// 受任务约束的会话不许调 Worker（判定见 [`indirect_gate`]）。在 binding 校验与 Broker 之前拦，
/// 连 Worker 进程都不启动；拒绝一律 403，错误体里是 `ISSUE_INDIRECT_EXEC_DENIED` 或对应的 `ISSUE_GATE_*`。
/// 外部任务执行封顶（Q315）在前：`no_exec` 下同样 403，错误体里是 `ISSUE_EXEC_CAP_DENIED`。
pub(crate) async fn issue_gate(user_root: PathBuf, thread: Option<String>) -> Result<(), Response> {
    use crate::issues::exec_cap::{self, ExecCategory, ExecOrigin};
    let category = ExecCategory::PluginWorker;
    exec_cap::guard(
        user_root.clone(),
        thread.clone(),
        ExecOrigin::Agent,
        category,
    )
    .await
    .map_err(|denied| forbidden(denied.code, denied.message))?;
    indirect_gate::guard(user_root, thread, IndirectAction::PluginWorker)
        .await
        .map_err(|denied| forbidden(denied.code, denied.message))
}

fn forbidden(code: &'static str, message: String) -> Response {
    (
        StatusCode::FORBIDDEN,
        Json(serde_json::json!({ "error": message, "code": code })),
    )
        .into_response()
}

/// 错误码随响应体回传：Agent 只能从这里看到真实原因（例如插件自己报的
/// `CHILD_PROCESS_DENIED`），只给状态码会被误读成 Host 拒绝。
fn worker_error(error: String) -> Response {
    (
        worker_status(&error),
        Json(serde_json::json!({ "error": error })),
    )
        .into_response()
}

fn worker_status(error: &str) -> StatusCode {
    // 插件自己返回的错误文本不受 Host 控制，不能按关键字归到 403 / 404。
    if error.starts_with(PLUGIN_WORKER_REMOTE_ERROR) {
        StatusCode::UNPROCESSABLE_ENTITY
    } else if error == HOST_ONLY_METHOD || error.contains("DENIED") || error.contains("POLICY") {
        StatusCode::FORBIDDEN
    } else if error.contains("MISSING") || error.contains("NOT_FOUND") {
        StatusCode::NOT_FOUND
    } else if error.contains("TIMEOUT") {
        StatusCode::GATEWAY_TIMEOUT
    } else if error.contains("INVALID") {
        StatusCode::BAD_REQUEST
    } else {
        StatusCode::UNPROCESSABLE_ENTITY
    }
}

#[cfg(test)]
#[path = "plugin_worker_policy_tests.rs"]
mod policy_tests;
#[cfg(test)]
#[path = "plugin_worker_service_policy_tests.rs"]
mod service_policy_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin_worker::codes::PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH;

    #[test]
    fn plugin_reported_errors_are_not_mistaken_for_host_denials() {
        let remote = format!(
            "{PLUGIN_WORKER_REMOTE_ERROR}:-32000:CHILD_PROCESS_DENIED: child_process disabled"
        );
        assert_eq!(worker_status(&remote), StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            worker_status(&format!("{PLUGIN_WORKER_REMOTE_ERROR}:-32001:NOT_FOUND")),
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }

    #[test]
    fn agent_route_forces_agent_origin_even_if_sidecar_claims_host() {
        let mut request: WorkerInvokeRequest = serde_json::from_value(serde_json::json!({
            "client_request_id": null,
            "caller": {
                "plugin_id": "p", "plugin_version": "1.0.0", "worker_id": "main",
                "worker_instance_id": "i", "workspace_id": null, "workspace_instance_id": null,
                "snapshot_version": null, "skill_name": null, "thread_id": "t",
                "stream_id": "s", "origin": "host"
            },
            "service_id": null, "method": "control.resume", "params_json": "{}",
            "policy": "sandbox", "timeout_ms": null
        }))
        .unwrap();
        request.caller.origin = WorkerCallerOrigin::Host;
        stamp_agent_origin(&mut request);
        assert_eq!(request.caller.origin, WorkerCallerOrigin::Agent);
        assert_eq!(worker_status(HOST_ONLY_METHOD), StatusCode::FORBIDDEN);
    }

    #[test]
    fn host_policy_errors_stay_forbidden() {
        assert_eq!(
            worker_status("PLUGIN_WORKER_POLICY_DENIED"),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            worker_status(PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH),
            StatusCode::FORBIDDEN
        );
        let with_detail = format!(
            "{PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH}:worker isolation \"sandboxed_plugin\" \
             does not accept policy \"unrestricted\", use \"sandbox\" or \"trusted\""
        );
        assert_eq!(worker_status(&with_detail), StatusCode::FORBIDDEN);
        assert_eq!(
            worker_status("PLUGIN_WORKER_METHOD_NOT_DECLARED"),
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }
}
