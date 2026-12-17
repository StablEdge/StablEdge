//! 面板上的中转开关与每台手机的安全档开关：能力位缺失时不出现、参数对、关之前要确认。

use crossterm::event::KeyCode;
use serde_json::json;

use super::*;
use crate::mobile::ROW_PAIR;

/// 设备行从这里开始（开关、添加手机之后）。
const FIRST_DEVICE: usize = ROW_PAIR + 1;

fn status(relay_enabled: bool) -> Value {
    json!({
        "available": true,
        "enabled": true,
        "relay": {"enabled": relay_enabled, "state": if relay_enabled { "online" } else { "disabled" }},
        "devices": [
            {"device_id": "d1", "name": "Pixel", "online": true,
             "safety_allowed": false, "safety_key_registered": false},
            {"device_id": "d2", "name": "iPhone", "online": false,
             "safety_allowed": true, "safety_key_registered": true},
        ],
    })
}

fn all_caps() -> MobileCaps {
    MobileCaps {
        relay: true,
        device_safety: true,
        safety_key: true,
    }
}

fn state_with(caps: MobileCaps, relay_enabled: bool) -> MobileState {
    let mut state = MobileState {
        caps,
        ..MobileState::default()
    };
    state.apply(&status(relay_enabled));
    state
}

fn panel_at(cursor: usize) -> MobilePanel {
    MobilePanel {
        cursor,
        ..MobilePanel::default()
    }
}

#[test]
fn caps_come_only_from_an_explicit_host_list() {
    let listed = HostInfo::parse(&json!({"host": {"capabilities": [
        MOBILE_RELAY, MOBILE_DEVICE_SAFETY, MOBILE_SAFETY_KEY
    ]}}));
    assert_eq!(MobileCaps::of(&listed), all_caps());
    // 老宿主不报清单、或清单里没有：一律没有。
    assert_eq!(
        MobileCaps::of(&HostInfo::parse(&json!({}))),
        MobileCaps::default()
    );
    let partial = HostInfo::parse(&json!({"host": {"capabilities": [MOBILE_RELAY]}}));
    let caps = MobileCaps::of(&partial);
    assert!(caps.relay && !caps.device_safety && !caps.safety_key);
}

#[test]
fn apply_reads_relay_and_device_safety_fields() {
    let state = state_with(all_caps(), true);
    let relay = state.relay_shown().expect("relay");
    assert!(relay.enabled);
    assert_eq!(relay.state, RELAY_ONLINE);
    assert_eq!(relay.code, None);
    assert!(!state.devices[0].safety_allowed && !state.devices[0].safety_key_registered);
    assert!(state.devices[1].safety_allowed && state.devices[1].safety_key_registered);
    let backoff =
        Relay::parse(&json!({"relay": {"enabled": true, "state": "backoff", "code": "E1"}}));
    assert_eq!(backoff.and_then(|r| r.code), Some("E1".to_owned()));
}

#[test]
fn relay_entry_hidden_without_capability_or_relay_field() {
    let mut state = state_with(MobileCaps::default(), true);
    assert!(state.relay_shown().is_none());
    assert!(state.relay_line().is_none());
    let mut panel = panel_at(FIRST_DEVICE);
    assert_eq!(panel.key(KeyCode::Char('r'), &state), PanelAction::Stay);
    assert!(panel.confirm_off.is_none());
    // 能力列了但宿主没带 relay（总闸关着时就不带）：同样没有。
    state.caps = all_caps();
    state.apply(&json!({"available": true, "devices": []}));
    assert!(state.relay_shown().is_none() && state.relay_line().is_none());
}

#[test]
fn device_safety_hidden_without_capability() {
    let state = state_with(MobileCaps::default(), false);
    let mut panel = panel_at(FIRST_DEVICE);
    assert_eq!(panel.key(KeyCode::Char('s'), &state), PanelAction::Stay);
    assert!(panel.confirm_off.is_none());
}

#[test]
fn relay_on_is_direct_and_sends_enabled_true() {
    let state = state_with(all_caps(), false);
    let mut panel = panel_at(ROW_PAIR);
    assert_eq!(
        panel.key(KeyCode::Char('R'), &state),
        PanelAction::Relay(true)
    );
    assert_eq!(relay_params(true), json!({"enabled": true}));
}

#[test]
fn relay_off_needs_confirmation_and_sends_enabled_false() {
    let state = state_with(all_caps(), true);
    let mut panel = panel_at(ROW_PAIR);
    assert_eq!(panel.key(KeyCode::Char('r'), &state), PanelAction::Stay);
    assert_eq!(panel.confirm_off, Some(SettingOff::Relay));
    // 别的键只是取消，不关面板。
    assert_eq!(panel.key(KeyCode::Esc, &state), PanelAction::Stay);
    assert!(panel.confirm_off.is_none());
    panel.key(KeyCode::Char('r'), &state);
    assert_eq!(panel.key(KeyCode::Enter, &state), PanelAction::Relay(false));
    assert_eq!(relay_params(false), json!({"enabled": false}));
}

#[test]
fn device_safety_toggle_carries_the_cursor_device_id() {
    let state = state_with(all_caps(), false);
    // d1 关着：S 直接打开。
    let mut panel = panel_at(FIRST_DEVICE);
    assert_eq!(
        panel.key(KeyCode::Char('s'), &state),
        PanelAction::DeviceSafety {
            device_id: "d1".into(),
            allowed: true
        }
    );
    // d2 开着：先确认，Y 才关，带的是 d2。
    panel.cursor = FIRST_DEVICE + 1;
    assert_eq!(panel.key(KeyCode::Char('S'), &state), PanelAction::Stay);
    assert_eq!(panel.confirm_off, Some(SettingOff::Safety("d2".into())));
    assert_eq!(
        panel.key(KeyCode::Char('y'), &state),
        PanelAction::DeviceSafety {
            device_id: "d2".into(),
            allowed: false
        }
    );
    assert_eq!(
        device_safety_params("d2", false),
        json!({"device_id": "d2", "allowed": false})
    );
    // 不在设备行上按 S 什么也不做。
    panel.cursor = ROW_PAIR;
    assert_eq!(panel.key(KeyCode::Char('s'), &state), PanelAction::Stay);
    assert!(panel.confirm_off.is_none());
}

#[test]
fn clamp_drops_confirmation_that_no_longer_applies() {
    let mut state = state_with(all_caps(), true);
    let mut panel = MobilePanel {
        confirm_off: Some(SettingOff::Relay),
        ..MobilePanel::default()
    };
    // 别处已经把中转关了。
    state.apply(&status(false));
    panel.clamp(&state);
    assert!(panel.confirm_off.is_none());
    // 设备被移除。
    panel.confirm_off = Some(SettingOff::Safety("d2".into()));
    state.apply(&json!({"available": true, "devices": []}));
    panel.clamp(&state);
    assert!(panel.confirm_off.is_none());
}

#[test]
fn settings_line_only_with_relay() {
    let state = state_with(all_caps(), true);
    assert!(state.relay_line().is_some());
    // 总闸关了：宿主不带 relay，这一行也没有。
    let mut off = state_with(all_caps(), true);
    off.apply(&json!({"available": false}));
    assert!(off.relay_line().is_none());
}
