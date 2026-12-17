use serde_json::json;

use super::pair::{pair_event, PairEvent};
use super::*;
use crate::mobile::commands::MobileDeviceView;
use crate::mobile::devices::MobileDevice;
use crate::mobile::events::{
    MobilePairRequestPayload, MobilePairResolvedPayload, MobileSafetyKeyRequestPayload,
};

fn device(id: &str, online: bool) -> MobileDeviceView {
    // 走 serde：账本字段以后加了（带缺省值）也不用改这里。
    let device: MobileDevice = serde_json::from_value(json!({
        "device_id": id, "name": format!("phone {id}"), "model": "iPhone16,1", "os": "iOS 18",
        "paired_at": 1_764_000_000_i64, "last_seen_at": 1_764_000_600_i64,
    }))
    .expect("device");
    MobileDeviceView {
        device,
        online,
        safety_allowed: false,
        safety_key_fingerprint: Some("ABCD EF01".into()),
    }
}

fn status(beta: bool) -> MobileStatus {
    MobileStatus {
        beta_enabled: beta,
        enabled: true,
        listening: true,
        port: Some(47321),
        fingerprint: Some("F".repeat(43)),
        devices: vec![device("dev_a", true), device("dev_b", false)],
    }
}

#[test]
fn gate_off_reports_only_unavailable() {
    // 关着时只给不可用与「终端能开闸」能力位，设备一项不露。
    let view = status_view(&status(false));
    assert_eq!(view, json!({ "available": false, "beta_settable": true }));
}

#[test]
fn beta_settable_is_declared_in_both_shapes() {
    assert_eq!(status_view(&status(false))[BETA_SETTABLE_FIELD], true);
    assert_eq!(status_view(&status(true))[BETA_SETTABLE_FIELD], true);
}

#[test]
fn gate_on_reports_switch_devices_and_online_count() {
    let view = status_view(&status(true));
    assert_eq!(view["available"], true);
    assert_eq!(view["enabled"], true);
    assert_eq!(view["listening"], true);
    assert_eq!(view["online"], 1);
    let devices = view["devices"].as_array().expect("devices");
    assert_eq!(devices.len(), 2);
    assert_eq!(devices[0]["device_id"], "dev_a");
    assert_eq!(devices[0]["name"], "phone dev_a");
    assert_eq!(devices[0]["last_seen_at"], 1_764_000_600_i64);
    assert_eq!(devices[0]["online"], true);
    assert_eq!(devices[1]["online"], false);
    // 证书指纹、端口、审批公钥指纹不出桥。
    let text = view.to_string();
    assert!(!text.contains("FFFF") && !text.contains("47321") && !text.contains("ABCD"));
}

#[test]
fn devices_report_safety_switch_and_whether_a_key_is_registered() {
    let mut status = status(true);
    status.devices[1].safety_allowed = true;
    status.devices[1].safety_key_fingerprint = None;
    let view = status_view(&status);
    let devices = view["devices"].as_array().expect("devices");
    assert_eq!(devices[0]["safety_allowed"], false);
    assert_eq!(devices[0]["safety_key_registered"], true);
    assert_eq!(devices[1]["safety_allowed"], true);
    assert_eq!(devices[1]["safety_key_registered"], false);
}

#[test]
fn pairing_view_carries_matrix_and_expiry_but_not_the_svg() {
    let code = MobilePairingCode {
        uri: "stabledge-companion://pair?v=2&t=abc".into(),
        svg: "<svg/>".into(),
        expires_at: 1_764_000_000,
        hosts: vec!["192.0.2.10".into()],
        port: 47321,
        fingerprint: "F".repeat(43),
        relay_url: None,
        short_uri: Some("stabledge-companion://pair?v=3&m=lan&t=abc".into()),
        short_svg: Some("<svg/>".into()),
        short_min_app: "1.1".into(),
    };
    let view = pairing_view(&code).expect("view");
    let modules = view["modules"].as_array().expect("modules");
    assert!(modules.len() >= 21);
    assert!(modules
        .iter()
        .all(|row| row.as_array().map(Vec::len) == Some(modules.len())));
    assert_eq!(view["expires_at"], 1_764_000_000_i64);
    assert_eq!(view["hosts"], json!(["192.0.2.10"]));
    assert_eq!(view["port"], 47321);
    assert!(view["relay_url"].is_null());
    assert!(view.get("svg").is_none() && view.get("fingerprint").is_none());
    assert_eq!(
        view["short_uri"],
        "stabledge-companion://pair?v=3&m=lan&t=abc"
    );
    assert_eq!(view["short_min_app"], "1.1");
    assert!(view["short_modules"]
        .as_array()
        .is_some_and(|m| m.len() >= 21));
    assert!(view.get("short_svg").is_none());
}

/// 宿主出不了短码（指纹解不开）时：三个短码字段里只有版本要求还在，终端照画 v2。
#[test]
fn pairing_view_without_a_short_code() {
    let code = MobilePairingCode {
        uri: "stabledge-companion://pair?v=2&h=&t=abc".into(),
        svg: "<svg/>".into(),
        expires_at: 1_764_000_000,
        hosts: Vec::new(),
        port: 47321,
        fingerprint: "F".repeat(43),
        relay_url: Some("https://relay.example.com".into()),
        short_uri: None,
        short_svg: None,
        short_min_app: "1.1".into(),
    };
    let view = pairing_view(&code).expect("view");
    assert!(view["short_uri"].is_null() && view["short_modules"].is_null());
    assert_eq!(view["short_min_app"], "1.1");
}

fn pair_request_raw() -> String {
    serde_json::to_string(&MobilePairRequestPayload {
        request_id: "req-1".into(),
        name: "phone a".into(),
        model: "iPhone16,1".into(),
        os: "iOS 18".into(),
        address: "192.0.2.20".into(),
        via: "relay".into(),
        expires_at: 1_764_000_060_000,
    })
    .expect("request")
}

fn pair_resolved_raw() -> String {
    serde_json::to_string(&MobilePairResolvedPayload {
        request_id: "req-1".into(),
        outcome: "timeout".into(),
        device_id: None,
    })
    .expect("resolved")
}

#[test]
fn pair_events_are_not_forwarded_when_gate_is_off() {
    assert_eq!(
        pair_event(false, &pair_request_raw(), PairEvent::Request),
        None
    );
    assert_eq!(
        pair_event(false, &pair_resolved_raw(), PairEvent::Resolved),
        None
    );
}

#[test]
fn pair_request_forwards_whitelisted_fields() {
    let data = pair_event(true, &pair_request_raw(), PairEvent::Request).expect("forwarded");
    assert_eq!(
        data,
        json!({
            "request_id": "req-1", "name": "phone a", "model": "iPhone16,1", "os": "iOS 18",
            "address": "192.0.2.20", "via": "relay", "expires_at": 1_764_000_060_000_i64,
        })
    );
}

#[test]
fn pair_resolved_forwards_outcome_and_drops_unknown_fields() {
    let data = pair_event(true, &pair_resolved_raw(), PairEvent::Resolved).expect("forwarded");
    assert_eq!(
        data,
        json!({ "request_id": "req-1", "outcome": "timeout", "device_id": null })
    );
    let extra = r#"{"request_id":"r","outcome":"accepted","device_id":"dev_x","secret":"s"}"#;
    let data = pair_event(true, extra, PairEvent::Resolved).expect("forwarded");
    assert!(data.get("secret").is_none());
    assert_eq!(data["device_id"], "dev_x");
    assert_eq!(pair_event(true, "not json", PairEvent::Resolved), None);
}

#[test]
fn safety_key_events_forward_whitelisted_fields_only_when_gate_is_open() {
    let raw = serde_json::to_string(&MobileSafetyKeyRequestPayload {
        request_id: "sk-1".into(),
        device_id: "dev_a".into(),
        device_name: "phone a".into(),
        model: "iPhone16,1".into(),
        fingerprint: "ABCD EF01 2345 6789".into(),
        expires_at: 1_764_000_060_000,
    })
    .expect("request");
    assert_eq!(pair_event(false, &raw, PairEvent::SafetyKeyRequest), None);
    let data = pair_event(true, &raw, PairEvent::SafetyKeyRequest).expect("forwarded");
    assert_eq!(
        data,
        json!({
            "request_id": "sk-1", "device_id": "dev_a", "device_name": "phone a",
            "model": "iPhone16,1", "fingerprint": "ABCD EF01 2345 6789",
            "expires_at": 1_764_000_060_000_i64,
        })
    );
    let resolved = r#"{"request_id":"sk-1","outcome":"accepted","public_key":"k"}"#;
    let data = pair_event(true, resolved, PairEvent::SafetyKeyResolved).expect("forwarded");
    assert_eq!(data, json!({ "request_id": "sk-1", "outcome": "accepted" }));
}

#[test]
fn every_confirm_event_is_forwarded_under_its_host_name() {
    use crate::ipc::constants::thread_events;
    use crate::tui_bridge::protocol::mobile_events;
    assert_eq!(
        PairEvent::SafetyKeyRequest.host_event(),
        thread_events::MOBILE_SAFETY_KEY_REQUEST
    );
    assert_eq!(
        PairEvent::SafetyKeyResolved.bridge_event(),
        mobile_events::MOBILE_SAFETY_KEY_RESOLVED
    );
    // 四种都挂监听，桥事件与宿主事件同名、互不重复。
    let names: std::collections::HashSet<_> = PairEvent::ALL
        .iter()
        .map(|kind| kind.host_event())
        .collect();
    assert_eq!(names.len(), PairEvent::ALL.len());
    for kind in PairEvent::ALL {
        assert_eq!(kind.host_event(), kind.bridge_event());
    }
}

#[test]
fn pair_events_map_to_bridge_event_names() {
    assert_eq!(
        PairEvent::Request.bridge_event(),
        events::MOBILE_PAIR_REQUEST
    );
    assert_eq!(
        PairEvent::Resolved.bridge_event(),
        events::MOBILE_PAIR_RESOLVED
    );
    // 与宿主事件同名，终端文档按图形版事件对照即可。
    assert_eq!(PairEvent::Request.host_event(), events::MOBILE_PAIR_REQUEST);
    assert_eq!(
        PairEvent::Resolved.host_event(),
        events::MOBILE_PAIR_RESOLVED
    );
}

#[test]
fn host_errors_map_to_keys_and_gate_off_becomes_bridge_code() {
    let off = host_error(SerializableError::new(MOBILE_FEATURE_DISABLED, "off"));
    assert_eq!(off.code, codes::MOBILE_UNAVAILABLE);
    assert_eq!(
        off.message,
        super::super::text::render(keys::UNAVAILABLE, &[])
    );

    let listen = host_error(SerializableError::new(MOBILE_LISTEN_FAILED, "x"));
    assert_eq!(listen.code, MOBILE_LISTEN_FAILED);
    assert_eq!(
        listen.message,
        super::super::text::render(keys::LISTEN_FAILED, &[])
    );

    // 纯终端宿主没有监听句柄：码照搬，配专门的文案。
    let unwired = host_error(SerializableError::new(MOBILE_LISTENER_UNAVAILABLE, "x"));
    assert_eq!(unwired.code, MOBILE_LISTENER_UNAVAILABLE);
    assert_eq!(
        unwired.message,
        super::super::text::render(keys::LISTENER_UNAVAILABLE, &[])
    );

    let unknown = host_error(SerializableError::new(MOBILE_DEVICE_UNKNOWN, "x"));
    assert_eq!(unknown.code, MOBILE_DEVICE_UNKNOWN);

    let other = host_error(SerializableError::new("MOBILE_DEVICE_SAVE_FAILED", "x"));
    assert_eq!(other.code, "MOBILE_DEVICE_SAVE_FAILED");
    assert_eq!(
        other.message,
        super::super::text::render(keys::FAILED, &[("code", "MOBILE_DEVICE_SAVE_FAILED")])
    );
}
