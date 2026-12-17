//! `host_capabilities`：宿主每轮探好塞进请求，机器层四项加账号层 `enterprise_context` 每次都下发给
//! sidecar；前端传不进来。

use super::*;
use crate::host::capabilities::{Avail, HostCapabilities, NotifyCap, ScreenCap};
use serde_json::{json, Value};

const NO_SCREEN: HostCapabilities = HostCapabilities {
    screen_capture: ScreenCap::NoDisplay,
    agent_browser: Avail::Unavailable,
    desktop_notify: NotifyCap::NoSession,
    browser_user_session: Avail::Unavailable,
};

fn request(body: Value) -> SendMessageRequest {
    serde_json::from_value(body).unwrap()
}

fn base() -> Value {
    json!({
        "message": "hi",
        "thread_id": "t",
        "stream_id": "s",
        "model_key": "gpt-real",
    })
}

fn payload(request: &SendMessageRequest) -> Value {
    serde_json::to_value(request.sidecar_payload("quota".into()).unwrap()).unwrap()
}

#[test]
fn host_filled_capabilities_are_sent_with_every_field() {
    let mut request = request(base());
    request.host_capabilities = Some(NO_SCREEN);
    request.enterprise_context = Some(Avail::Unavailable);
    assert_eq!(
        payload(&request)["host_capabilities"],
        json!({
            "screen_capture": "no_display",
            "agent_browser": "unavailable",
            "desktop_notify": "no_session",
            "browser_user_session": "unavailable",
            "enterprise_context": "unavailable",
        })
    );
}

#[test]
fn enterprise_context_is_unavailable_only_for_a_personal_session() {
    assert_eq!(enterprise_context_for(Some("")), Avail::Unavailable);
    assert_eq!(enterprise_context_for(Some("company-1")), Avail::Available);
    assert_eq!(enterprise_context_for(None), Avail::Available);
}

#[test]
fn frontend_cannot_supply_enterprise_context() {
    let mut body = base();
    body["enterprise_context"] = json!("unavailable");
    let request = request(body);
    assert_eq!(request.enterprise_context, None);
    assert_eq!(
        payload(&request)["host_capabilities"]["enterprise_context"],
        "available"
    );
}

#[test]
fn frontend_cannot_supply_capabilities() {
    let mut body = base();
    body["host_capabilities"] = json!({ "screen_capture": "available" });
    let request = request(body);
    assert_eq!(request.host_capabilities, None);
}

#[test]
fn unfilled_capabilities_are_probed_when_the_payload_is_built() {
    let sent = payload(&request(base()));
    let object = sent["host_capabilities"]
        .as_object()
        .expect("capabilities are always sent");
    for field in [
        "screen_capture",
        "agent_browser",
        "desktop_notify",
        "browser_user_session",
        "enterprise_context",
    ] {
        assert!(object[field].is_string(), "{field} must be sent");
    }
}
