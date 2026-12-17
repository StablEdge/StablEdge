//! 面板状态机在三种宿主下的行为：能开闸且关着、能开闸且开着、老宿主（没有 `beta_settable`）。

use crossterm::event::KeyCode;
use serde_json::json;

use super::super::*;

fn state_of(data: serde_json::Value) -> MobileState {
    let mut state = MobileState::default();
    state.apply(&data);
    state
}

/// 宿主支持 `mobile.beta_set`、总闸关着。
fn settable_off() -> MobileState {
    state_of(json!({"available": false, "beta_settable": true}))
}

/// 宿主支持 `mobile.beta_set`、总闸开着、一台设备。
fn settable_on() -> MobileState {
    state_of(json!({
        "available": true, "beta_settable": true, "enabled": true, "listening": true,
        "devices": [{"device_id": "d1", "name": "Pixel", "online": true}],
    }))
}

/// 老宿主：没有 `beta_settable`。
fn legacy(available: bool) -> MobileState {
    state_of(json!({
        "available": available, "enabled": true,
        "devices": [{"device_id": "d1", "name": "Pixel", "online": true}],
    }))
}

#[test]
fn settable_and_off_keeps_the_entry_and_offers_enable() {
    let state = settable_off();
    assert!(state.beta_settable && !state.available);
    assert!(state.entry() && state.gate_off_view());
    assert_eq!(state.marker(), None);
    let mut panel = MobilePanel::default();
    // 方向键、d、r 都不理；Enter / 空格开闸，Esc 关面板。
    assert_eq!(panel.key(KeyCode::Down, &state), PanelAction::Stay);
    assert_eq!(panel.key(KeyCode::Char('d'), &state), PanelAction::Stay);
    assert_eq!(panel.key(KeyCode::Char('r'), &state), PanelAction::Stay);
    assert_eq!(panel.key(KeyCode::Enter, &state), PanelAction::BetaOn);
    assert_eq!(panel.key(KeyCode::Char(' '), &state), PanelAction::BetaOn);
    assert_eq!(panel.key(KeyCode::Esc, &state), PanelAction::Close);
    assert_eq!(MobilePanel::beta_row(&state), None);
}

#[test]
fn gate_closing_elsewhere_resets_the_panel() {
    let state = settable_off();
    let mut panel = MobilePanel {
        cursor: 2,
        confirm: Some("d1".into()),
        confirm_beta_off: true,
        ..MobilePanel::default()
    };
    panel.clamp(&state);
    assert_eq!(panel.cursor, ROW_SWITCH);
    assert!(panel.confirm.is_none() && !panel.confirm_beta_off && panel.pairing.is_none());
}

#[test]
fn settable_and_on_has_a_beta_row_after_devices_with_confirmation() {
    let state = settable_on();
    assert!(state.entry() && !state.gate_off_view());
    assert_eq!(MobilePanel::beta_row(&state), Some(3));
    let mut panel = MobilePanel::default();
    // 原有两行照旧。
    assert_eq!(panel.key(KeyCode::Enter, &state), PanelAction::Toggle);
    for _ in 0..10 {
        panel.key(KeyCode::Down, &state);
    }
    assert_eq!(panel.cursor, 3);
    assert!(panel.device(&state).is_none());
    // d 在这一行上什么也不做。
    panel.key(KeyCode::Char('d'), &state);
    assert!(panel.confirm.is_none() && !panel.confirm_beta_off);
    // Enter 先进确认，别的键（含 Esc）只取消、不关面板。
    assert_eq!(panel.key(KeyCode::Enter, &state), PanelAction::Stay);
    assert!(panel.confirm_beta_off);
    assert_eq!(panel.key(KeyCode::Esc, &state), PanelAction::Stay);
    assert!(!panel.confirm_beta_off);
    panel.key(KeyCode::Enter, &state);
    assert_eq!(panel.key(KeyCode::Char('x'), &state), PanelAction::Stay);
    assert!(!panel.confirm_beta_off);
    // Enter / Y 才真的关。
    panel.key(KeyCode::Enter, &state);
    assert_eq!(panel.key(KeyCode::Char('Y'), &state), PanelAction::BetaOff);
    panel.key(KeyCode::Enter, &state);
    assert_eq!(panel.key(KeyCode::Enter, &state), PanelAction::BetaOff);
}

#[test]
fn legacy_host_behaves_as_before() {
    // 关着：入口全藏，面板（万一开着）也开不了闸。
    let off = legacy(false);
    assert!(!off.beta_settable && !off.entry() && !off.gate_off_view());
    let mut panel = MobilePanel::default();
    assert_eq!(panel.key(KeyCode::Enter, &off), PanelAction::Stay);
    assert_eq!(panel.key(KeyCode::Esc, &off), PanelAction::Close);

    // 开着：没有总闸那一行，光标最远到最后一台设备。
    let on = legacy(true);
    assert!(on.entry());
    assert_eq!(MobilePanel::beta_row(&on), None);
    let mut panel = MobilePanel::default();
    for _ in 0..10 {
        panel.key(KeyCode::Down, &on);
    }
    assert_eq!(panel.cursor, 2);
    assert_eq!(panel.device(&on).map(|d| d.id.as_str()), Some("d1"));
    assert_eq!(panel.key(KeyCode::Enter, &on), PanelAction::Stay);
    assert_eq!(panel.confirm.as_deref(), Some("d1"));
    assert!(!panel.confirm_beta_off);
}

#[test]
fn beta_settable_is_read_from_every_status_shape() {
    let mut state = settable_on();
    state.apply(&json!({"available": false, "beta_settable": true}));
    assert!(state.beta_settable && state.devices.is_empty());
    state.apply(&json!({"available": true}));
    assert!(!state.beta_settable);
    state.apply(&serde_json::Value::Null);
    assert!(!state.beta_settable && !state.entry());
}
