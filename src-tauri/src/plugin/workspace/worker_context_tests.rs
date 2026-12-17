//! Worker 读 Agent 绑定的界面快照：会话有效、界面获授 `agent.context`、快照不旧于绑定版本才能
//! 读，返回最新一版；插件或 workspace 对不上、窗口会话、没发布过快照、会话不存在一律拒绝。

use super::super::agent_surface_fixture::*;
use super::super::surface_capability::WORKSPACE_SURFACE_KIND;
use super::super::window_surface::WINDOW_SURFACE_KIND;
use super::*;

const FIRST_JSON: &str = r#"{"step":1}"#;
const SECOND_JSON: &str = r#"{"step":2}"#;
const OTHER_PLUGIN_ID: &str = "com.example.other";
const OTHER_WORKSPACE_ID: &str = "side";
const UNKNOWN_INSTANCE_ID: &str = "not-a-session";

fn binding(instance_id: &str, snapshot_version: u64) -> WorkerContextBinding<'_> {
    WorkerContextBinding {
        instance_id,
        plugin_id: PLUGIN_ID,
        workspace_id: WORKSPACE_ID,
        snapshot_version,
    }
}

fn denied(result: Result<PluginWorkspaceContextSnapshot, PluginWorkspaceError>) -> bool {
    matches!(result, Err(PluginWorkspaceError::PermissionDenied))
}

#[test]
fn returns_the_latest_snapshot_for_an_older_binding() {
    let fixture = fixture(&[AGENT_CONTEXT]);
    let instance = fixture.open(WORKSPACE_SURFACE_KIND);
    let service = &fixture.service;
    let bound = service
        .publish_context(&instance, FIRST_JSON)
        .expect("publish 1");
    service
        .publish_context(&instance, SECOND_JSON)
        .expect("publish 2");
    let snapshot = service
        .worker_agent_context(&binding(&instance, bound.version))
        .expect("read");
    assert_eq!(snapshot.version, bound.version + 1);
    assert_eq!(snapshot.context_json, SECOND_JSON);
}

#[test]
fn missing_or_older_snapshot_is_denied() {
    let fixture = fixture(&[AGENT_CONTEXT]);
    let instance = fixture.open(WORKSPACE_SURFACE_KIND);
    let service = &fixture.service;
    assert!(denied(service.worker_agent_context(&binding(&instance, 0))));
    let published = service
        .publish_context(&instance, FIRST_JSON)
        .expect("publish");
    let ahead = binding(&instance, published.version + 1);
    assert!(denied(service.worker_agent_context(&ahead)));
}

#[test]
fn ui_without_agent_context_grant_is_denied() {
    let fixture = fixture(&[]);
    let instance = fixture.open(WORKSPACE_SURFACE_KIND);
    let result = fixture.service.worker_agent_context(&binding(&instance, 0));
    assert!(denied(result));
}

#[test]
fn mismatched_plugin_or_workspace_is_denied() {
    let fixture = fixture(&[AGENT_CONTEXT]);
    let instance = fixture.open(WORKSPACE_SURFACE_KIND);
    let service = &fixture.service;
    let version = service
        .publish_context(&instance, FIRST_JSON)
        .expect("publish")
        .version;
    for (plugin_id, workspace_id) in [
        (OTHER_PLUGIN_ID, WORKSPACE_ID),
        (PLUGIN_ID, OTHER_WORKSPACE_ID),
    ] {
        let mismatched = WorkerContextBinding {
            plugin_id,
            workspace_id,
            ..binding(&instance, version)
        };
        assert!(denied(service.worker_agent_context(&mismatched)));
    }
}

#[test]
fn window_or_unknown_session_is_denied() {
    let fixture = fixture(&[AGENT_CONTEXT]);
    let window = fixture.open(WINDOW_SURFACE_KIND);
    let service = &fixture.service;
    assert!(denied(service.worker_agent_context(&binding(&window, 0))));
    let unknown = service.worker_agent_context(&binding(UNKNOWN_INSTANCE_ID, 0));
    assert!(matches!(unknown, Err(PluginWorkspaceError::SessionExpired)));
}
