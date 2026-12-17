use super::*;
use crate::plugin::generated_workspace_protocol::errors;

const PLUGIN_A: &str = "dev.alpha";
const PLUGIN_B: &str = "dev.beta";
const MAIN_LABEL: &str = "main";
const WORKSPACE_LABEL: &str = "workspace-1-1";
const WINDOW_A1: &str = "plugin-window-1-1";
const WINDOW_A2: &str = "plugin-window-1-2";
const WINDOW_B1: &str = "plugin-window-1-3";
const HANDLE_A1: &str = "handlea1handlea1";
const HANDLE_A2: &str = "handlea2handlea2";
const HANDLE_B1: &str = "handleb1handleb1";
const INSTANCE: &str = "instance-0000-0001";

fn request(
    sender_kind: PluginMessageSurfaceKind,
    target: PluginSurfaceMessageTarget,
    window_handle: Option<&str>,
) -> PluginSurfacePostMessageRequest {
    PluginSurfacePostMessageRequest {
        instance_id: INSTANCE.to_string(),
        sender_kind,
        target,
        window_handle: window_handle.map(str::to_string),
        data: serde_json::json!({ "hello": "world" }),
    }
}

fn host_labels() -> Vec<String> {
    vec![MAIN_LABEL.to_string(), WORKSPACE_LABEL.to_string()]
}

fn plugin_windows() -> Vec<RouteCandidate> {
    [
        (WINDOW_A1, HANDLE_A1, PLUGIN_A),
        (WINDOW_A2, HANDLE_A2, PLUGIN_A),
        (WINDOW_B1, HANDLE_B1, PLUGIN_B),
    ]
    .into_iter()
    .map(|(label, handle, plugin_id)| RouteCandidate {
        label: label.to_string(),
        handle: handle.to_string(),
        plugin_id: plugin_id.to_string(),
    })
    .collect()
}

#[test]
fn routing_never_reaches_other_plugins_windows() {
    for target in [
        PluginSurfaceMessageTarget::All,
        PluginSurfaceMessageTarget::Window,
    ] {
        let labels = plan_labels(
            PLUGIN_A,
            target,
            None,
            MAIN_LABEL,
            &host_labels(),
            &plugin_windows(),
        );
        assert!(labels.contains(&WINDOW_A1.to_string()));
        assert!(labels.contains(&WINDOW_A2.to_string()));
        assert!(!labels.contains(&WINDOW_B1.to_string()));
    }
}

#[test]
fn handle_of_another_plugin_is_silently_dropped() {
    let labels = plan_labels(
        PLUGIN_A,
        PluginSurfaceMessageTarget::Window,
        Some(HANDLE_B1),
        MAIN_LABEL,
        &host_labels(),
        &plugin_windows(),
    );
    assert!(labels.is_empty());
    let missing = plan_labels(
        PLUGIN_A,
        PluginSurfaceMessageTarget::Window,
        Some("unknownhandle000"),
        MAIN_LABEL,
        &host_labels(),
        &plugin_windows(),
    );
    assert!(missing.is_empty());
}

#[test]
fn handle_target_reaches_only_that_window() {
    let labels = plan_labels(
        PLUGIN_A,
        PluginSurfaceMessageTarget::Window,
        Some(HANDLE_A2),
        WINDOW_A1,
        &host_labels(),
        &plugin_windows(),
    );
    assert_eq!(labels, vec![WINDOW_A2.to_string()]);
}

#[test]
fn routing_skips_the_sender_window_and_filters_by_kind() {
    let from_window = plan_labels(
        PLUGIN_A,
        PluginSurfaceMessageTarget::All,
        None,
        WINDOW_A1,
        &host_labels(),
        &plugin_windows(),
    );
    assert!(!from_window.contains(&WINDOW_A1.to_string()));
    assert!(from_window.contains(&WINDOW_A2.to_string()));
    assert!(from_window.contains(&MAIN_LABEL.to_string()));

    let panels_only = plan_labels(
        PLUGIN_A,
        PluginSurfaceMessageTarget::Workspace,
        None,
        WINDOW_A1,
        &host_labels(),
        &plugin_windows(),
    );
    assert_eq!(panels_only, host_labels());

    let windows_only = plan_labels(
        PLUGIN_A,
        PluginSurfaceMessageTarget::Window,
        None,
        MAIN_LABEL,
        &host_labels(),
        &plugin_windows(),
    );
    assert_eq!(
        windows_only,
        vec![WINDOW_A1.to_string(), WINDOW_A2.to_string()]
    );
}

#[test]
fn plugin_window_sender_identity_is_filled_by_host() {
    let caller = Caller::PluginWindow {
        plugin_id: PLUGIN_A.to_string(),
        handle: HANDLE_A1.to_string(),
        instance_id: INSTANCE.to_string(),
    };
    // 插件窗口里声称自己是侧栏面板：宿主忽略，仍按窗口身份填写。
    let forged = request(
        PluginMessageSurfaceKind::Workspace,
        PluginSurfaceMessageTarget::All,
        None,
    );
    let (plugin_id, from) = resolve_sender(caller, &forged).expect("sender");
    assert_eq!(plugin_id, PLUGIN_A);
    assert_eq!(from.surface_kind, PluginMessageSurfaceKind::Window);
    assert_eq!(from.window_handle.as_deref(), Some(HANDLE_A1));
}

#[test]
fn plugin_window_must_use_its_own_session() {
    let caller = Caller::PluginWindow {
        plugin_id: PLUGIN_A.to_string(),
        handle: HANDLE_A1.to_string(),
        instance_id: "another-instance-id".to_string(),
    };
    let error = resolve_sender(
        caller,
        &request(
            PluginMessageSurfaceKind::Window,
            PluginSurfaceMessageTarget::All,
            None,
        ),
    )
    .expect_err("foreign session");
    assert_eq!(error.code, errors::PLUGIN_WINDOW_PERMISSION_DENIED);
}

#[test]
fn host_window_senders_cannot_claim_a_window_identity() {
    let caller = Caller::HostWindow {
        session_plugin_id: Some(PLUGIN_A.to_string()),
    };
    let error = resolve_sender(
        caller.clone(),
        &request(
            PluginMessageSurfaceKind::Window,
            PluginSurfaceMessageTarget::All,
            None,
        ),
    )
    .expect_err("forged window sender");
    assert_eq!(error.code, errors::PLUGIN_SURFACE_MESSAGE_INVALID);

    let (plugin_id, from) = resolve_sender(
        caller,
        &request(
            PluginMessageSurfaceKind::Page,
            PluginSurfaceMessageTarget::All,
            None,
        ),
    )
    .expect("page sender");
    assert_eq!(plugin_id, PLUGIN_A);
    assert_eq!(from.surface_kind, PluginMessageSurfaceKind::Page);
    assert_eq!(from.window_handle, None);
}

#[test]
fn unknown_sessions_and_foreign_windows_are_rejected() {
    let no_session = Caller::HostWindow {
        session_plugin_id: None,
    };
    let message = request(
        PluginMessageSurfaceKind::Workspace,
        PluginSurfaceMessageTarget::All,
        None,
    );
    assert_eq!(
        resolve_sender(no_session, &message)
            .expect_err("expired session")
            .code,
        errors::PLUGIN_WINDOW_PERMISSION_DENIED
    );
    assert_eq!(
        resolve_sender(Caller::Other, &message)
            .expect_err("other window")
            .code,
        errors::PLUGIN_WINDOW_PERMISSION_DENIED
    );
}

#[test]
fn window_handle_requires_window_target() {
    let invalid = request(
        PluginMessageSurfaceKind::Workspace,
        PluginSurfaceMessageTarget::All,
        Some(HANDLE_A1),
    );
    assert_eq!(
        validate_target(&invalid).expect_err("handle with all").code,
        errors::PLUGIN_SURFACE_MESSAGE_INVALID
    );
    let valid = request(
        PluginMessageSurfaceKind::Workspace,
        PluginSurfaceMessageTarget::Window,
        Some(HANDLE_A1),
    );
    assert!(validate_target(&valid).is_ok());
}

#[test]
fn oversized_messages_are_rejected() {
    // JSON 字符串两侧各有一个引号。
    let fits = serde_json::Value::String("a".repeat(MAX_MESSAGE_BYTES - 2));
    assert!(check_size(&fits).is_ok());
    let over = serde_json::Value::String("a".repeat(MAX_MESSAGE_BYTES - 1));
    let error = check_size(&over).expect_err("too large");
    assert_eq!(error.code, errors::PLUGIN_SURFACE_MESSAGE_TOO_LARGE);
    let details = error.details.expect("details");
    assert_eq!(details.limit_bytes, Some(MAX_MESSAGE_BYTES as u64));
    assert_eq!(details.actual_bytes, Some(MAX_MESSAGE_BYTES as u64 + 1));
}

#[test]
fn rate_limit_is_per_plugin_sliding_window() {
    let now = Instant::now();
    let mut history = VecDeque::new();
    for _ in 0..MAX_MESSAGES_PER_PLUGIN {
        assert!(admit(&mut history, now));
    }
    assert!(!admit(&mut history, now));
    assert!(admit(&mut history, now + RATE_WINDOW));
}

#[test]
fn rate_limit_does_not_leak_between_plugins() {
    let plugin = "test.messaging.rate.one";
    let other = "test.messaging.rate.two";
    for _ in 0..MAX_MESSAGES_PER_PLUGIN {
        assert!(admit_plugin(plugin));
    }
    assert!(!admit_plugin(plugin));
    assert!(admit_plugin(other));
}

#[test]
fn limits_match_the_design() {
    assert_eq!(MAX_MESSAGE_BYTES, 65_536);
    assert_eq!(MAX_MESSAGES_PER_PLUGIN, 60);
    assert_eq!(RATE_WINDOW, Duration::from_secs(1));
}
