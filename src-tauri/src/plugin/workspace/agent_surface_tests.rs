//! Q459 契约 §1、§2：各界面会话对 `agent.*`、`account.*` 的宿主判定。夹具把声明的能力
//! 全部授予，这里只看界面拦截；窗口里上下文发布、读取、事件、截图、绑定复核逐项仍被拒。

use super::agent_surface_fixture::*;
use super::editor_surface::EDITOR_SURFACE_KIND;
use super::surface_capability::{TOPBAR_SURFACE_KIND, WORKSPACE_SURFACE_KIND};
use super::window_surface::WINDOW_SURFACE_KIND;
use super::PluginWorkspaceError::PermissionDenied;

const CONTEXT_JSON: &str = r#"{"draft":"surface"}"#;
const ACTION_EVENT: &str = "surface.ping";

fn all_granted() -> Fixture {
    fixture(&DECLARED)
}

#[test]
fn workspace_session_allows_every_granted_agent_and_account_capability() {
    let fixture = all_granted();
    let service = &fixture.service;
    let instance = fixture.open(WORKSPACE_SURFACE_KIND);
    for capability in DECLARED {
        let result = service.authorized_session(&instance, capability);
        assert!(result.is_ok(), "{capability}");
    }
}

#[test]
fn window_session_allows_lite_trigger_and_account_capabilities() {
    let fixture = all_granted();
    let service = &fixture.service;
    let instance = fixture.open(WINDOW_SURFACE_KIND);
    let allowed = [AGENT_LITE, AGENT_TRIGGER, STORAGE_KV];
    for capability in allowed.into_iter().chain(ACCOUNT_CAPABILITIES) {
        let result = service.authorized_session(&instance, capability);
        assert!(result.is_ok(), "{capability}");
    }
    for capability in [AGENT_CONTEXT, AGENT_EVENTS, AGENT_CAPTURE] {
        let result = service.authorized_session(&instance, capability);
        assert!(matches!(result, Err(PermissionDenied)), "{capability}");
    }
}

#[test]
fn editor_and_topbar_sessions_deny_every_agent_and_account_capability() {
    let fixture = all_granted();
    let service = &fixture.service;
    for surface in [EDITOR_SURFACE_KIND, TOPBAR_SURFACE_KIND] {
        let instance = fixture.open(surface);
        for capability in DECLARED.into_iter().filter(|value| *value != STORAGE_KV) {
            let result = service.authorized_session(&instance, capability);
            let label = format!("{surface} {capability}");
            assert!(matches!(result, Err(PermissionDenied)), "{label}");
        }
        let kv = service.authorized_session(&instance, STORAGE_KV);
        assert!(kv.is_ok(), "{surface}");
    }
}

#[test]
fn window_session_still_cannot_publish_or_read_context() {
    let fixture = all_granted();
    let service = &fixture.service;
    let workspace = fixture.open(WORKSPACE_SURFACE_KIND);
    let control = service.publish_context(&workspace, CONTEXT_JSON);
    assert!(control.is_ok(), "workspace publishes");
    let window = fixture.open(WINDOW_SURFACE_KIND);
    let published = service.publish_context(&window, CONTEXT_JSON);
    assert!(matches!(published, Err(PermissionDenied)));
    let read = service.get_context(&window);
    assert!(matches!(read, Err(PermissionDenied)));
}

#[test]
fn window_session_still_cannot_invoke_agent_events() {
    let fixture = all_granted();
    let service = &fixture.service;
    let window = fixture.open(WINDOW_SURFACE_KIND);
    let payload = serde_json::json!({});
    let invoked = service.request_invoke_action(&window, ACTION_EVENT, payload, None, None);
    assert!(matches!(invoked, Err(PermissionDenied)));
}

#[test]
fn window_session_still_cannot_use_capture_providers() {
    let fixture = all_granted();
    let service = &fixture.service;
    let workspace = fixture.open(WORKSPACE_SURFACE_KIND);
    let control = service.validate_capture_provider(&workspace, CAPTURE_PROVIDER_ID);
    assert_eq!(
        control.ok(),
        Some(CAPTURE_MAX_LONG_EDGE),
        "returns declared long edge"
    );
    let window = fixture.open(WINDOW_SURFACE_KIND);
    let captured = service.validate_capture_provider(&window, CAPTURE_PROVIDER_ID);
    assert!(matches!(captured, Err(PermissionDenied)));
}

#[test]
fn window_session_still_fails_agent_binding_review() {
    let fixture = all_granted();
    let service = &fixture.service;
    let window = fixture.open(WINDOW_SURFACE_KIND);
    let skill = format!("plugin.{PLUGIN_ID}");
    let bound = service.validate_agent_binding(&window, PLUGIN_ID, WORKSPACE_ID, 0, &skill);
    assert!(matches!(bound, Err(PermissionDenied)));
}
