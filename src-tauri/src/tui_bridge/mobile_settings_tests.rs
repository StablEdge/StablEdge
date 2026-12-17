use serde_json::json;

use super::*;
use crate::mobile::events::MobileRelayState;

fn relay_url(enabled: bool) -> MobileRelayUrl {
    MobileRelayUrl {
        url: "https://relay.example.invalid".into(),
        is_default: true,
        default_url: "https://relay.example.invalid".into(),
        enabled,
    }
}

#[test]
fn relay_view_carries_switch_state_and_code_but_not_the_url() {
    let state = MobileRelayStatePayload {
        state: MobileRelayState::Backoff,
        code: Some("MOBILE_RELAY_UNREACHABLE".into()),
    };
    let view = relay_view(&relay_url(true), &state);
    assert_eq!(
        view,
        json!({ "enabled": true, "state": "backoff", "code": "MOBILE_RELAY_UNREACHABLE" })
    );
    let off = relay_view(&relay_url(false), &MobileRelayStatePayload::default());
    assert_eq!(
        off,
        json!({ "enabled": false, "state": "disabled", "code": null })
    );
    assert!(!view.to_string().contains("relay.example"));
}

#[test]
fn relay_is_attached_only_when_the_gate_is_open() {
    let relay = json!({ "enabled": true, "state": "online", "code": null });
    let mut open = json!({ "available": true, "beta_settable": true, "enabled": true });
    attach_relay(&mut open, relay.clone());
    assert_eq!(open[RELAY_FIELD], relay);
    let closed_shape = json!({ "available": false, "beta_settable": true });
    let mut closed = closed_shape.clone();
    attach_relay(&mut closed, relay);
    assert_eq!(closed, closed_shape);
}
