//! `memory_model` 的单测：视图解析（完整、可空项、坏回包）、模型不存在、旧包没有这条路由、白名单与路径编码。

use std::sync::Arc;

use serde_json::{json, Value};

use super::super::channel::testing::{ScriptedChannel, SERIAL};
use super::super::channel::{self, METHOD_CONFIG_REQUEST};
use super::*;

const REVISION: &str = "sha256:00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

fn view() -> Value {
    json!({
        "active_revision": REVISION,
        "model": {
            "id": "chat-a",
            "provider_model_name": "upstream-a",
            "display_name": "Chat A",
            "capabilities": {"reasoning": true},
            "context_window": 128000,
            "effective_max_output_tokens": 8192,
            "max_upstream_attempts": 4
        },
        "provider": {
            "id": "main",
            "type": "general_messages",
            "effective_base_url": "https://api.example.test",
            "effective_origin": "https://api.example.test"
        },
        "pricing": {"pricing_mode": "per_token", "currency": "CNY"},
        "key_refs": [
            {"key_ref": "keychain:main-2", "priority": 5},
            {"key_ref": "keychain:main-1", "priority": 10}
        ]
    })
}

#[test]
fn a_full_view_is_parsed_with_key_refs_only() {
    let parsed = parse_view(&view(), "chat-a").unwrap();
    assert_eq!(parsed.active_revision, REVISION);
    assert_eq!(parsed.provider_model_name.as_deref(), Some("upstream-a"));
    assert_eq!(parsed.display_name, "Chat A");
    assert_eq!(parsed.capabilities, json!({"reasoning": true}));
    assert_eq!(parsed.context_window, Some(128_000));
    assert_eq!(parsed.effective_max_output_tokens, Some(8192));
    assert_eq!(parsed.max_upstream_attempts, Some(4));
    assert_eq!(parsed.provider_id.as_deref(), Some("main"));
    assert_eq!(parsed.provider_type.as_deref(), Some("general_messages"));
    assert_eq!(
        parsed.effective_origin.as_deref(),
        Some("https://api.example.test")
    );
    assert_eq!(
        parsed.pricing,
        Some(json!({"pricing_mode": "per_token", "currency": "CNY"}))
    );
    assert_eq!(parsed.key_refs, ["keychain:main-2", "keychain:main-1"]);
}

#[test]
fn nullable_items_become_none() {
    let mut body = view();
    for field in [
        "provider_model_name",
        "context_window",
        "effective_max_output_tokens",
        "max_upstream_attempts",
    ] {
        body["model"][field] = Value::Null;
    }
    body["provider"] = Value::Null;
    body["pricing"] = Value::Null;
    body["key_refs"] = json!([]);
    let parsed = parse_view(&body, "chat-a").unwrap();
    assert_eq!(parsed.provider_model_name, None);
    assert_eq!(parsed.context_window, None);
    assert_eq!(parsed.effective_max_output_tokens, None);
    assert_eq!(parsed.max_upstream_attempts, None);
    assert_eq!(parsed.provider_id, None);
    assert_eq!(parsed.effective_base_url, None);
    assert_eq!(parsed.pricing, None);
    assert!(parsed.key_refs.is_empty());
}

#[test]
fn unexpected_views_are_not_parsed() {
    let broken: [(&str, fn(&mut Value)); 9] = [
        ("bad revision", |b| {
            b["active_revision"] = json!("sha256:abc")
        }),
        ("other model", |b| b["model"]["id"] = json!("chat-b")),
        ("zero attempts", |b| {
            b["model"]["max_upstream_attempts"] = json!(0)
        }),
        ("negative attempts", |b| {
            b["model"]["max_upstream_attempts"] = json!(-1)
        }),
        ("huge attempts", |b| {
            b["model"]["max_upstream_attempts"] = json!(u64::from(u32::MAX) + 1)
        }),
        ("text window", |b| {
            b["model"]["context_window"] = json!("128k")
        }),
        ("provider list", |b| b["provider"] = json!([])),
        ("key ref missing", |b| {
            b["key_refs"] = json!([{"priority": 1}])
        }),
        ("no key refs", |b| {
            b.as_object_mut().unwrap().remove("key_refs");
        }),
    ];
    for (name, breaks) in broken {
        let mut body = view();
        breaks(&mut body);
        assert_eq!(parse_view(&body, "chat-a"), None, "{name}");
    }
}

#[test]
fn the_route_is_allowed_and_the_model_id_is_one_encoded_segment() {
    assert_eq!(
        view_route("vendor/model:v1 x"),
        "/v1/config/effective/models/vendor%2Fmodel%3Av1%20x"
    );
    for id in ["chat-a", "vendor/model:v1 x"] {
        assert!(
            config_proxy::check(METHOD_GET, &view_route(id)).is_ok(),
            "{id}"
        );
    }
    assert!(config_proxy::check(METHOD_GET, "/v1/config/effective/models/a/b").is_err());
    assert!(config_proxy::check("PATCH", &view_route("chat-a")).is_err());
}

fn install(reply: Value) -> Arc<ScriptedChannel> {
    let scripted =
        Arc::new(ScriptedChannel::new().on(METHOD_CONFIG_REQUEST, move |_| Ok(reply.clone())));
    channel::install(scripted.clone());
    scripted
}

#[tokio::test]
async fn the_view_is_read_once() {
    let _serial = SERIAL.lock().await;
    let scripted = install(json!({"status": 200, "body": view()}));
    let snapshot = memory_model_snapshot("chat-a").await.unwrap().unwrap();
    channel::clear();
    assert_eq!(snapshot.max_upstream_attempts, Some(4));
    let calls = scripted.calls.lock().unwrap();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].1["method"], "GET");
    assert_eq!(calls[0].1["path"], "/v1/config/effective/models/chat-a");
}

#[tokio::test]
async fn a_missing_model_is_none_and_other_failures_are_errors() {
    let _serial = SERIAL.lock().await;
    install(json!({"status": 404, "body": {"error_code": "MODEL_CONFIG_NOT_FOUND"}}));
    assert_eq!(memory_model_snapshot("chat-a").await.unwrap(), None);
    // 旧包没有这条路由：同样是 404，但不是「模型不存在」，不能当成 None。
    install(json!({"status": 404, "body": {"error_code": "NOT_FOUND"}}));
    assert_eq!(
        memory_model_snapshot("chat-a").await.unwrap_err().code,
        ERR_QUERY_FAILED
    );
    install(json!({"status": 200, "body": {"active_revision": REVISION}}));
    assert_eq!(
        memory_model_snapshot("chat-a").await.unwrap_err().code,
        ERR_BAD_REPLY
    );
    channel::clear();
    assert_eq!(
        memory_model_snapshot("chat-a").await.unwrap_err().code,
        channel::ERR_NOT_READY
    );
}
