use serde_json::json;

use super::*;
use crate::channel::generated_inbound::{ChannelProvider, SCHEMA_VERSION};
use crate::channel::inbound_message::parse;

fn event(sender: serde_json::Value, message: serde_json::Value) -> ChannelInboundEvent {
    ChannelInboundEvent {
        schema_version: SCHEMA_VERSION,
        event_id: "ev1".into(),
        provider: ChannelProvider::Lark,
        account_id: "cli_a".into(),
        peer: json!({ "id": "oc_1", "type": "dm" }),
        sender,
        message,
        reply_target: json!({}),
        received_at: 0,
    }
}

#[test]
fn peer_pending_carries_route_id_but_only_the_name_for_display() {
    let named = event(
        json!({ "id": "ou_1", "name": " 张三 " }),
        json!({ "text": "hi" }),
    );
    let payload = peer_pending_payload(&named).unwrap();
    assert_eq!(payload.provider, "lark");
    assert_eq!(payload.peer_id, "oc_1");
    assert_eq!(payload.peer_display, "张三");
    let nameless = event(json!({ "id": "ou_1" }), json!({ "text": "hi" }));
    assert_eq!(peer_pending_payload(&nameless).unwrap().peer_display, "");
}

#[test]
fn text_snippet_is_redacted_and_clipped() {
    let long = format!("token=sk-secret-value {}", "字".repeat(SNIPPET_MAX_CHARS));
    let inbound = event(json!({ "name": "张三" }), json!({ "text": long }));
    let payload = inbound_payload(&inbound, &parse(&inbound.message), "thread-1");
    assert_eq!(payload.content_kind, inbox::CONTENT_TEXT);
    let snippet = payload.snippet.unwrap();
    assert!(!snippet.contains("sk-secret-value"));
    assert!(snippet.chars().count() <= SNIPPET_MAX_CHARS);
    assert_eq!(payload.thread_id, "thread-1");
}

#[test]
fn attachments_and_other_kinds_have_no_snippet() {
    for (kind, expected) in [
        ("image", CONTENT_IMAGE),
        ("file", CONTENT_FILE),
        ("unsupported", CONTENT_OTHER),
    ] {
        let inbound = event(
            json!({ "name": "张三" }),
            json!({ "type": kind, "text": "说明", "attachments": [{ "attachment_id": "a1" }] }),
        );
        let payload = inbound_payload(&inbound, &parse(&inbound.message), "thread-1");
        assert_eq!(payload.content_kind, expected);
        assert_eq!(payload.snippet, None);
    }
}

#[test]
fn event_names_are_registered_for_codegen() {
    let names: Vec<&str> = HOST_EVENTS.iter().map(|&(_, value)| value).collect();
    assert_eq!(names, [CHANNEL_PEER_PENDING, CHANNEL_INBOUND]);
    assert!(crate::ipc::constants::events::ALL
        .iter()
        .all(|&(_, value)| !names.contains(&value)));
}
