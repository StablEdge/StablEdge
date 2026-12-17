use crossterm::event::KeyCode;
use serde_json::json;

use super::*;

fn status_two() -> serde_json::Value {
    json!({
        "available": true,
        "enabled": true,
        "listening": true,
        "online": 1,
        "devices": [
            {"device_id": "d1", "name": "Pixel", "model": "P8", "os": "android",
             "paired_at": 1, "last_seen_at": 100, "online": true},
            {"device_id": "d2", "name": "iPhone", "model": "15", "os": "ios",
             "paired_at": 2, "last_seen_at": 50, "online": false},
        ],
    })
}

fn state_two() -> MobileState {
    let mut state = MobileState::default();
    state.apply(&status_two());
    state
}

#[test]
fn apply_reads_devices_and_reports_new_ones() {
    let mut state = MobileState::default();
    let added = state.apply(&status_two());
    assert_eq!(added, vec!["Pixel".to_owned(), "iPhone".to_owned()]);
    assert!(state.available && state.enabled && state.listening);
    assert_eq!(state.devices.len(), 2);
    assert_eq!(state.devices[0].last_seen_at, 100);
    assert_eq!(state.online(), 1);
    // 同一份再来一次：没有新设备。
    assert!(state.apply(&status_two()).is_empty());
}

#[test]
fn unavailable_clears_everything_and_hides_marker() {
    let mut state = state_two();
    assert_eq!(state.marker(), Some(1));
    let added = state.apply(&json!({"available": false, "enabled": true}));
    assert!(added.is_empty());
    assert!(!state.available && !state.enabled && !state.listening);
    assert!(state.devices.is_empty());
    assert_eq!(state.marker(), None);
    // 老宿主没有这一项。
    state.apply(&serde_json::Value::Null);
    assert!(!state.available);
}

#[test]
fn marker_needs_an_online_phone() {
    let mut state = MobileState::default();
    state.apply(&json!({"available": true, "enabled": true, "devices": []}));
    assert_eq!(state.marker(), None);
}

#[test]
fn command_hidden_only_for_mobile_when_unavailable() {
    assert_eq!(command::visible_with(COMMAND, false), Some(false));
    assert_eq!(command::visible_with(COMMAND, true), Some(true));
    assert_eq!(command::visible_with("model", false), None);
}

#[test]
fn pairing_parse_requires_square_matrix() {
    let good = json!({
        "uri": "stabledge://pair?x=1", "modules": [[true, false], [false, true]],
        "expires_at": 10, "hosts": ["h1"], "port": 7000, "relay_url": null,
    });
    let pairing = Pairing::parse(&good).expect("square");
    assert_eq!(pairing.modules.len(), 2);
    assert_eq!(pairing.hosts, vec!["h1".to_owned()]);
    assert_eq!(pairing.port, 7000);
    assert!(pairing.relay_url.is_none());

    let ragged = json!({"uri": "u", "modules": [[true, false], [true]]});
    assert!(Pairing::parse(&ragged).is_none());
    let empty = json!({"uri": "u", "modules": []});
    assert!(Pairing::parse(&empty).is_none());
    assert!(Pairing::parse(&json!({"uri": "u"})).is_none());
}

#[test]
fn expiry_states() {
    assert_eq!(expiry(100, 100), Expiry::Expired);
    assert_eq!(expiry(90, 100), Expiry::Expired);
    assert_eq!(expiry(160, 100), Expiry::Left(60));
    assert_eq!(expiry(100 + NO_EXPIRY_AFTER_SECS + 1, 100), Expiry::Never);
}

fn pairing_at(expires_at: i64) -> Pairing {
    Pairing {
        uri: "u".into(),
        modules: vec![vec![true]],
        expires_at,
        hosts: Vec::new(),
        port: 0,
        relay_url: None,
    }
}

#[test]
fn ticking_only_while_counting_down() {
    let mut panel = MobilePanel::default();
    assert!(!panel.ticking(0));
    panel.pairing = Some(pairing_at(60));
    assert!(panel.ticking(0));
    assert!(!panel.ticking(60));
    panel.pairing = Some(pairing_at(NO_EXPIRY_AFTER_SECS * 2));
    assert!(!panel.ticking(0));
}

#[test]
fn panel_rows_toggle_and_pair() {
    let state = state_two();
    let mut panel = MobilePanel::default();
    assert_eq!(panel.key(KeyCode::Enter, &state), PanelAction::Toggle);
    assert_eq!(panel.key(KeyCode::Up, &state), PanelAction::Stay);
    assert_eq!(panel.cursor, ROW_SWITCH);
    panel.key(KeyCode::Down, &state);
    assert_eq!(panel.key(KeyCode::Char(' '), &state), PanelAction::Pair);
    for _ in 0..10 {
        panel.key(KeyCode::Down, &state);
    }
    assert_eq!(panel.cursor, 3);
    assert_eq!(panel.device(&state).map(|d| d.id.as_str()), Some("d2"));
    assert_eq!(panel.key(KeyCode::Esc, &state), PanelAction::Close);
}

#[test]
fn revoke_needs_second_confirmation() {
    let state = state_two();
    let mut panel = MobilePanel {
        cursor: 2,
        ..MobilePanel::default()
    };
    // d 先进确认，别的键取消。
    assert_eq!(panel.key(KeyCode::Char('d'), &state), PanelAction::Stay);
    assert_eq!(panel.confirm.as_deref(), Some("d1"));
    assert_eq!(panel.key(KeyCode::Char('x'), &state), PanelAction::Stay);
    assert!(panel.confirm.is_none());
    // Esc 在确认里也只是取消，不关面板。
    panel.key(KeyCode::Enter, &state);
    assert_eq!(panel.key(KeyCode::Esc, &state), PanelAction::Stay);
    assert!(panel.confirm.is_none());
    // Enter 进确认，Y 真移除。
    panel.key(KeyCode::Enter, &state);
    assert_eq!(
        panel.key(KeyCode::Char('Y'), &state),
        PanelAction::Revoke("d1".into())
    );
    // 不在设备行上按 d 什么也不做。
    panel.cursor = ROW_PAIR;
    panel.key(KeyCode::Delete, &state);
    assert!(panel.confirm.is_none());
}

#[test]
fn qr_view_keys() {
    let state = state_two();
    let mut panel = MobilePanel {
        pairing: Some(pairing_at(60)),
        ..MobilePanel::default()
    };
    assert_eq!(panel.key(KeyCode::Char('r'), &state), PanelAction::Pair);
    assert_eq!(panel.key(KeyCode::Enter, &state), PanelAction::Stay);
    assert_eq!(panel.key(KeyCode::Esc, &state), PanelAction::HidePair);
}

#[test]
fn clamp_after_device_removed() {
    let mut state = state_two();
    let mut panel = MobilePanel {
        cursor: 3,
        confirm: Some("d2".into()),
        pairing: None,
        confirm_beta_off: false,
        confirm_off: None,
        links: Vec::new(),
    };
    state.apply(&json!({"available": true, "devices": [
        {"device_id": "d1", "name": "Pixel", "online": true}
    ]}));
    panel.clamp(&state);
    assert_eq!(panel.cursor, 2);
    assert!(panel.confirm.is_none());
    state.apply(&json!({"available": true, "devices": []}));
    panel.clamp(&state);
    assert_eq!(panel.cursor, ROW_PAIR);
}
