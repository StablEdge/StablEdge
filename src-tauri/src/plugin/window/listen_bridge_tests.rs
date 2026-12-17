use super::*;
use crate::ipc::constants::events::AGENT_STREAM;

const WINDOW_A: &str = "plugin-window-1-1";
const WINDOW_B: &str = "plugin-window-1-2";

#[test]
fn whitelisted_events_are_admitted_for_plugin_windows() {
    for event in PLUGIN_WINDOW_LISTEN_EVENTS {
        assert_eq!(admit(WINDOW_A, event).ok(), Some(*event), "{event}");
    }
    assert!(admit(WINDOW_A, SYSTEM_THEME_CHANGED).is_ok());
    assert!(admit(WINDOW_A, PLUGIN_WINDOW_CHANGED).is_ok());
    assert!(admit(WINDOW_A, PLUGIN_SURFACE_MESSAGE).is_ok());
    assert!(admit(WINDOW_A, WINDOW_FOCUS_EVENT).is_ok());
    assert!(admit(WINDOW_A, WINDOW_BLUR_EVENT).is_ok());
}

#[test]
fn agent_stream_and_arbitrary_events_are_denied_with_guard_code() {
    for event in [
        AGENT_STREAM,
        "auth_token_updated",
        "sync_domain_updated",
        "plugin_lifecycle_changed",
        "tauri://drag-drop",
        "tauri://close-requested",
        "*",
        "",
        "system_theme_changed ",
    ] {
        let error = admit(WINDOW_A, event).expect_err(event);
        assert_eq!(error.code, guard::COMMAND_DENIED_CODE, "{event}");
    }
}

#[test]
fn non_plugin_window_callers_are_denied() {
    for caller in [
        "main",
        "workspace-1-2",
        "plugin-web-1-1",
        "browser-tab-g1-x",
        "browser-cookie-g1-x",
        "browser-clear-g1-x",
        "colleague-im",
        "",
    ] {
        let error = admit(caller, SYSTEM_THEME_CHANGED).expect_err(caller);
        assert_eq!(error.code, guard::COMMAND_DENIED_CODE, "{caller}");
    }
}

#[test]
fn whitelist_is_exactly_the_agreed_set() {
    let mut names = PLUGIN_WINDOW_LISTEN_EVENTS.to_vec();
    names.sort_unstable();
    names.dedup();
    assert_eq!(names.len(), PLUGIN_WINDOW_LISTEN_EVENTS.len());
    let mut expected = vec![
        "system_theme_changed",
        // 0.4.6 主题：用户切主题的广播，payload 只有 themeId / revision
        "ui_theme_changed",
        "plugin_window_changed",
        "plugin_surface_message",
        // Q459 窗口中继回推：宿主只 emit_to 目标窗口，且已按窗口会话复核授权
        "plugin_window_relay_event",
        "tauri://focus",
        "tauri://blur",
    ];
    expected.sort_unstable();
    assert_eq!(names, expected);
}

#[test]
fn unlisten_releases_only_the_callers_own_subscription() {
    let mut registry = Registry::default();
    let a = registry.reserve();
    let b = registry.reserve();
    assert_eq!(registry.insert(a, WINDOW_A, 11), None);
    assert_eq!(registry.insert(b, WINDOW_B, 22), None);

    assert_eq!(registry.take(WINDOW_B, a), None, "别的窗口不能退订");
    assert_eq!(registry.take(WINDOW_A, a), Some(11));
    assert_eq!(registry.take(WINDOW_A, a), None, "重复退订幂等");
    assert_eq!(registry.ids_of(WINDOW_B), vec![b]);
}

#[test]
fn window_destroy_releases_all_its_subscriptions() {
    let mut registry = Registry::default();
    for event_id in 0..3 {
        let id = registry.reserve();
        registry.insert(id, WINDOW_A, event_id);
    }
    let other = registry.reserve();
    registry.insert(other, WINDOW_B, 99);

    let mut released = registry.take_window(WINDOW_A);
    released.sort_unstable();
    assert_eq!(released, vec![0, 1, 2]);
    assert!(registry.ids_of(WINDOW_A).is_empty());
    assert_eq!(registry.ids_of(WINDOW_B), vec![other]);
    assert!(registry.take_window(WINDOW_A).is_empty());
}

#[test]
fn per_window_cap_evicts_the_oldest_subscription() {
    let mut registry = Registry::default();
    let first = registry.reserve();
    registry.insert(first, WINDOW_A, 1000);
    for event_id in 1..MAX_LISTENS_PER_WINDOW as u32 {
        let id = registry.reserve();
        assert_eq!(registry.insert(id, WINDOW_A, event_id), None);
    }
    let overflow = registry.reserve();
    assert_eq!(registry.insert(overflow, WINDOW_A, 5000), Some(1000));
    assert_eq!(registry.ids_of(WINDOW_A).len(), MAX_LISTENS_PER_WINDOW);
    assert_eq!(registry.take(WINDOW_A, first), None);
}

#[test]
fn caps_are_per_window() {
    let mut registry = Registry::default();
    for event_id in 0..MAX_LISTENS_PER_WINDOW as u32 {
        let id = registry.reserve();
        registry.insert(id, WINDOW_A, event_id);
    }
    let id = registry.reserve();
    assert_eq!(registry.insert(id, WINDOW_B, 7), None);
}

#[test]
fn commands_are_on_the_guard_allowlist() {
    assert!(guard::allows(WINDOW_A, LISTEN_COMMAND));
    assert!(guard::allows(WINDOW_A, UNLISTEN_COMMAND));
    for label in ["plugin-web-1-1", "browser-tab-g1-x"] {
        assert!(!guard::allows(label, LISTEN_COMMAND), "{label}");
        assert!(!guard::allows(label, UNLISTEN_COMMAND), "{label}");
    }
}
