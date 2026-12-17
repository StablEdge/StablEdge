use axum::http::StatusCode;

use super::super::PluginWorkspaceActionRequest;
use super::{classify_binding, WorkerErrorsBinding, WorkerErrorsRequest};

fn parse(body: serde_json::Value) -> WorkerErrorsRequest {
    match serde_json::from_value::<PluginWorkspaceActionRequest>(body) {
        Ok(PluginWorkspaceActionRequest::WorkerErrors(request)) => request,
        Ok(_) => panic!("worker_errors 被解析成了别的动作"),
        Err(error) => panic!("worker_errors 请求解析失败: {error}"),
    }
}

#[test]
fn surface_binding_is_parsed_from_the_shared_action_route() {
    let request = parse(serde_json::json!({
        "action": "worker_errors",
        "instance_id": "inst-1",
        "plugin_id": "demo.plugin",
        "workspace_id": "main",
        "snapshot_version": 7,
        "skill_name": "plugin.demo.plugin",
        "limit": 5,
    }));
    assert_eq!(request.limit, Some(5));
    assert_eq!(
        classify_binding(&request),
        Ok(WorkerErrorsBinding::Surface {
            instance_id: "inst-1",
            workspace_id: "main",
            snapshot_version: 7,
            skill_name: "plugin.demo.plugin",
        })
    );
}

#[test]
fn activation_binding_only_needs_plugin_id() {
    let request = parse(serde_json::json!({
        "action": "worker_errors",
        "plugin_id": "demo.plugin",
    }));
    assert_eq!(request.limit, None);
    assert_eq!(
        classify_binding(&request),
        Ok(WorkerErrorsBinding::Activation)
    );
}

#[test]
fn partial_surface_binding_or_blank_plugin_is_rejected() {
    let partial = parse(serde_json::json!({
        "action": "worker_errors",
        "plugin_id": "demo.plugin",
        "instance_id": "inst-1",
        "workspace_id": "main",
    }));
    assert_eq!(classify_binding(&partial), Err(StatusCode::BAD_REQUEST));
    let blank = parse(serde_json::json!({
        "action": "worker_errors",
        "plugin_id": "  ",
    }));
    assert_eq!(classify_binding(&blank), Err(StatusCode::BAD_REQUEST));
}

#[test]
fn missing_plugin_id_fails_to_deserialize() {
    let parsed = serde_json::from_value::<PluginWorkspaceActionRequest>(serde_json::json!({
        "action": "worker_errors",
    }));
    assert!(parsed.is_err());
}
