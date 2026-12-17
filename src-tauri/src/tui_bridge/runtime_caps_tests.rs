use serde_json::json;

use super::*;
use crate::host::capabilities::{Avail, NotifyCap, ScreenCap};

const ALL_AVAILABLE: HostCapabilities = HostCapabilities {
    screen_capture: ScreenCap::Available,
    agent_browser: Avail::Available,
    desktop_notify: NotifyCap::Available,
    browser_user_session: Avail::Available,
};

const HEADLESS: HostCapabilities = HostCapabilities {
    screen_capture: ScreenCap::NoDisplay,
    agent_browser: Avail::Unavailable,
    desktop_notify: NotifyCap::NoSession,
    browser_user_session: Avail::Unavailable,
};

fn capability_list(host: &Value) -> Vec<String> {
    host[fields::CAPABILITIES]
        .as_array()
        .expect("capabilities is an array")
        .iter()
        .map(|item| item.as_str().expect("string").to_owned())
        .collect()
}

#[test]
fn static_capabilities_are_appended_after_existing_ones() {
    let host = extend_host(
        json!({ "capabilities": ["oauth.loopback"], "environment": {} }),
        ALL_AVAILABLE,
    );
    let mut expected = vec!["oauth.loopback".to_owned()];
    expected.extend(capabilities::STATIC.iter().map(|item| (*item).to_owned()));
    assert_eq!(capability_list(&host), expected);
    assert_eq!(host["environment"], json!({}));
}

#[test]
fn static_capabilities_are_not_duplicated() {
    let host = extend_host(
        json!({ "capabilities": [capabilities::SCREEN_CAPTURE] }),
        ALL_AVAILABLE,
    );
    let list = capability_list(&host);
    for capability in capabilities::STATIC {
        assert_eq!(list.iter().filter(|item| *item == capability).count(), 1);
    }
}

#[test]
fn missing_capability_list_is_created() {
    let host = extend_host(json!({}), ALL_AVAILABLE);
    assert_eq!(capability_list(&host), capabilities::STATIC.to_vec());
}

#[test]
fn runtime_caps_carry_every_field_even_when_unavailable() {
    let host = extend_host(json!({ "capabilities": [] }), HEADLESS);
    assert_eq!(
        host[fields::RUNTIME_CAPS],
        json!({
            "screen_capture": "no_display",
            "agent_browser": "unavailable",
            "desktop_notify": "no_session",
            "browser_user_session": "unavailable",
        })
    );
}

#[test]
fn non_object_host_is_left_alone() {
    assert_eq!(extend_host(Value::Null, ALL_AVAILABLE), Value::Null);
}

#[test]
fn snapshot_matches_hello_runtime_caps() {
    let host = extend_host(json!({}), HEADLESS);
    assert_eq!(snapshot(HEADLESS), host[fields::RUNTIME_CAPS]);
}

#[test]
fn first_probe_is_only_recorded() {
    let mut last = None;
    assert!(!record(&mut last, HEADLESS));
    assert_eq!(last, Some(HEADLESS));
}

#[test]
fn unchanged_probe_is_not_published() {
    let mut last = Some(HEADLESS);
    assert!(!record(&mut last, HEADLESS));
}

#[test]
fn changed_probe_is_published_and_recorded() {
    let mut last = Some(ALL_AVAILABLE);
    let lost_display = HostCapabilities {
        screen_capture: ScreenCap::NoDisplay,
        ..ALL_AVAILABLE
    };
    assert!(record(&mut last, lost_display));
    assert_eq!(last, Some(lost_display));
    assert!(!should_publish(last.as_ref(), &lost_display));
}

#[test]
fn event_name_is_on_the_wire_vocabulary() {
    assert_eq!(
        events::HOST_CAPABILITIES_CHANGED,
        "host_capabilities_changed"
    );
    assert_eq!(fields::RUNTIME_CAPS, "runtime_caps");
}
