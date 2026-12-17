use axum::{http::StatusCode, Json};
use tokio::time::{sleep, Duration};

use super::action_error::WorkspaceActionError;
use crate::plugin_worker::control::agent_event::{
    clip_event_text, spawn_agent_event, AgentEvent, AgentEventKind, CAPTURE_TIMED_OUT,
};
use crate::security::server::SecurityState;

pub(super) struct CaptureViewRequest {
    pub instance_id: String,
    pub plugin_id: String,
    pub workspace_id: String,
    pub snapshot_version: u64,
    pub skill_name: String,
    pub thread_id: String,
    pub provider_id: String,
}

pub(super) async fn capture_view(
    state: &SecurityState,
    request: CaptureViewRequest,
) -> Result<Json<serde_json::Value>, WorkspaceActionError> {
    let CaptureViewRequest {
        instance_id,
        plugin_id,
        workspace_id,
        snapshot_version,
        skill_name,
        thread_id,
        provider_id,
    } = request;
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
    state
        .plugin_workspace
        .validate_capture_provider(&instance_id, &provider_id)
        .map_err(WorkspaceActionError::from_workspace)?;
    if thread_id.is_empty()
        || thread_id.len() > 128
        || !thread_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err(StatusCode::BAD_REQUEST.into());
    }
    let request_id = uuid::Uuid::new_v4().to_string();
    let name = format!("plugin-capture-{request_id}.png");
    let path = crate::commands::file_manager::manifest::thread_in_dir(
        &state.conversations_dir(),
        &thread_id,
    )
    .join(&name);
    state
        .plugin_workspace
        .request_emit(
            &plugin_id,
            &workspace_id,
            crate::plugin::generated_workspace_protocol::events::HOST_CAPTURE_REQUESTED,
            serde_json::json!({
                "request_id": request_id,
                "provider_id": provider_id,
                "thread_id": thread_id,
            }),
            Some(&instance_id),
        )
        .map_err(WorkspaceActionError::from_workspace)?;
    // 7c-3：截图结果摘要推给获授 `agent.events` 的 Worker，不含路径和图片内容。
    let push = |captured: bool| {
        let data = serde_json::json!({
            "provider_id": clip_event_text(&provider_id),
            "request_id": request_id,
            "captured": captured,
            "reason": (!captured).then_some(CAPTURE_TIMED_OUT),
        });
        let (kind, thread_id) = (AgentEventKind::CaptureResult, Some(thread_id.clone()));
        let agent_event = AgentEvent {
            kind,
            thread_id,
            stream_id: None,
            data,
        };
        spawn_agent_event(state.worker_broker.clone(), plugin_id.clone(), agent_event);
    };
    for _ in 0..400 {
        if path.is_file() {
            push(true);
            return Ok(Json(serde_json::json!({
                "captured": true,
                "path": path.to_string_lossy(),
                "name": name,
                "mime_type": "image/png",
            })));
        }
        sleep(Duration::from_millis(25)).await;
    }
    tracing::warn!(
        event = "plugin_capture_timed_out",
        plugin_id,
        workspace_id,
        provider_id,
        "plugin capture provider did not complete in time"
    );
    push(false);
    Err(StatusCode::GATEWAY_TIMEOUT.into())
}
