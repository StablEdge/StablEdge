//! `invoke_action`：Agent 给已绑定插件界面发动作，轮询快照版本判断是否生效。从
//! `plugin_workspace.rs` 原样搬出；7c-3 起生效 / 未生效的结果摘要还以 `control.agent_event`
//! （`action_result`）推给获授 `agent.events` 的插件 Worker，不含动作参数。

use axum::Json;
use tokio::time::sleep;

use super::action_error::WorkspaceActionError;
use super::constants::{ACTION_APPLY_POLL_ATTEMPTS, ACTION_APPLY_POLL_INTERVAL};
use crate::plugin::generated_workspace_protocol::errors::PLUGIN_WORKSPACE_SNAPSHOT_NOT_UPDATED;
use crate::plugin_worker::control::agent_event::{
    clip_event_text, spawn_agent_event, AgentEvent, AgentEventKind,
};
use crate::security::server::SecurityState;

pub(super) struct InvokeActionRequest {
    pub instance_id: String,
    pub plugin_id: String,
    pub workspace_id: String,
    pub snapshot_version: u64,
    pub skill_name: String,
    pub thread_id: Option<String>,
    pub stream_id: Option<String>,
    pub event: String,
    pub payload: serde_json::Value,
}

pub(super) async fn invoke_action(
    state: &SecurityState,
    request: InvokeActionRequest,
) -> Result<Json<serde_json::Value>, WorkspaceActionError> {
    let InvokeActionRequest {
        instance_id,
        plugin_id,
        workspace_id,
        snapshot_version,
        skill_name,
        thread_id,
        stream_id,
        event,
        payload,
    } = request;
    // 受任务约束的会话与 plugin_worker 同类拒绝：iframe 收到动作后能经桥再调 Worker。
    use crate::issues::exec_cap::{self, ExecCategory, ExecOrigin};
    let (origin, cap) = (ExecOrigin::Agent, ExecCategory::PluginWorkspace);
    exec_cap::guard(state.user_root(), thread_id.clone(), origin, cap).await?;
    let gate = crate::issues::indirect_gate::IndirectAction::PluginWorker;
    crate::issues::indirect_gate::guard(state.user_root(), thread_id.clone(), gate).await?;
    state
        .plugin_workspace
        .validate_agent_binding(
            &instance_id,
            &plugin_id,
            &workspace_id,
            snapshot_version,
            &skill_name,
        )
        .map_err(WorkspaceActionError::from_workspace)?;
    let previous_version = state
        .plugin_workspace
        .context_version(&instance_id)
        .map_err(WorkspaceActionError::from_workspace)?;
    let request_id = state
        .plugin_workspace
        .request_invoke_action(
            &instance_id,
            &event,
            payload,
            thread_id.as_deref(),
            stream_id.as_deref(),
        )
        .map_err(WorkspaceActionError::from_workspace)?;
    let push = |applied: bool, version: u64| {
        let data = serde_json::json!({
            "action": clip_event_text(&event),
            "request_id": request_id,
            "applied": applied,
            "snapshot_version": version,
            "error_code": (!applied).then_some(PLUGIN_WORKSPACE_SNAPSHOT_NOT_UPDATED),
        });
        let kind = AgentEventKind::ActionResult;
        let (thread_id, stream_id) = (thread_id.clone(), stream_id.clone());
        let agent_event = AgentEvent {
            kind,
            thread_id,
            stream_id,
            data,
        };
        spawn_agent_event(state.worker_broker.clone(), plugin_id.clone(), agent_event);
    };
    for _ in 0..ACTION_APPLY_POLL_ATTEMPTS {
        sleep(ACTION_APPLY_POLL_INTERVAL).await;
        let current_version = state
            .plugin_workspace
            .context_version(&instance_id)
            .map_err(WorkspaceActionError::from_workspace)?;
        if current_version > previous_version {
            state
                .plugin_workspace
                .record_action_outcome(&request_id, "action_applied", None);
            tracing::info!(
                event = "plugin_workspace_action_applied",
                instance_id = %instance_id,
                action_event = %event,
                snapshot_version = current_version,
                "plugin workspace action published a new snapshot"
            );
            push(true, current_version);
            return Ok(Json(serde_json::json!({
                "accepted": true,
                "applied": true,
                "snapshot_version": current_version,
            })));
        }
    }
    tracing::warn!(
        event = "plugin_workspace_action_not_applied",
        instance_id = %instance_id,
        action_event = %event,
        previous_version,
        "plugin workspace action did not publish a new snapshot"
    );
    state.plugin_workspace.record_action_outcome(
        &request_id,
        "action_not_applied",
        Some("snapshot_version_unchanged"),
    );
    push(false, previous_version);
    // 专用码而不是裸 422：Sidecar 据此提示模型先 get_context 核对版本，
    // 而不是把它当成笼统 REQUEST_FAILED 盲目重发。
    Err(WorkspaceActionError::from_workspace(
        crate::plugin::workspace::PluginWorkspaceError::SnapshotNotUpdated,
    ))
}
