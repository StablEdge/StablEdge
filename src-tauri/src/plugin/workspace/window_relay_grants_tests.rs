//! 窗口中继按窗口会话核授权（`window_relay_grants`）：没授予的能力不列入；非窗口会话、
//! 过期会话照常报错，前端改不了这份清单。

use super::super::agent_surface_fixture::*;
use super::super::surface_capability::WORKSPACE_SURFACE_KIND;
use super::super::PluginWorkspaceError;
use super::WINDOW_SURFACE_KIND;

const RELAYED: [&str; 5] = [
    AGENT_LITE,
    AGENT_TRIGGER,
    ACCOUNT_CAPABILITIES[0],
    ACCOUNT_CAPABILITIES[1],
    ACCOUNT_CAPABILITIES[2],
];

#[test]
fn window_session_lists_only_granted_relay_capabilities() {
    let fixture = fixture(&[AGENT_LITE, ACCOUNT_CAPABILITIES[0]]);
    let window = fixture.open(WINDOW_SURFACE_KIND);
    let granted = fixture
        .service
        .window_relay_grants(&window, &RELAYED)
        .expect("grants");
    assert_eq!(granted, vec![AGENT_LITE, ACCOUNT_CAPABILITIES[0]]);
}

#[test]
fn window_session_never_lists_context_events_or_capture() {
    let fixture = fixture(&DECLARED);
    let window = fixture.open(WINDOW_SURFACE_KIND);
    let candidates = [AGENT_CONTEXT, AGENT_EVENTS, AGENT_CAPTURE, AGENT_LITE];
    let granted = fixture
        .service
        .window_relay_grants(&window, &candidates)
        .expect("grants");
    assert_eq!(granted, vec![AGENT_LITE]);
}

#[test]
fn non_window_sessions_are_refused() {
    let fixture = fixture(&DECLARED);
    let workspace = fixture.open(WORKSPACE_SURFACE_KIND);
    let result = fixture.service.window_relay_grants(&workspace, &RELAYED);
    assert!(matches!(
        result,
        Err(PluginWorkspaceError::PermissionDenied)
    ));
}

#[test]
fn unknown_instance_reports_session_expired() {
    let fixture = fixture(&DECLARED);
    let result = fixture.service.window_relay_grants("missing", &RELAYED);
    assert!(matches!(result, Err(PluginWorkspaceError::SessionExpired)));
}
