use serde_json::json;

use super::imp::{config_request_of, origins_of};
use super::names::{events, methods};
use super::*;

#[test]
fn me_builds_claim_every_me_method_and_list_the_capability() {
    for method in methods::ALL {
        assert!(handles(method), "{method}");
        assert!(method.starts_with("me."), "{method}");
    }
    assert!(!handles("models.list"));
    assert!(!handles("me.unknown"));
    assert_eq!(capabilities(), ["me.models"]);
    assert_eq!(events::ME_CORE_STATUS, "me_core_status");
}

#[test]
fn the_key_method_is_scrubbed_after_dispatch() {
    assert!(super::super::protocol_secret::is_sensitive(
        methods::ME_KEY_SET
    ));
    assert!(!super::super::protocol_secret::is_sensitive(
        methods::ME_CONFIG_REQUEST
    ));
}

#[test]
fn config_request_needs_method_and_path_and_keeps_query_and_body() {
    let request = config_request_of(&json!({
        "method": "PUT",
        "path": "/providers/x",
        "query": {"a": "1"},
        "body": {"name": "n"},
        "extra": true,
    }))
    .expect("request");
    assert_eq!(request.method, "PUT");
    assert_eq!(request.path, "/providers/x");
    assert_eq!(
        request
            .query
            .as_ref()
            .and_then(|q| q.get("a"))
            .map(String::as_str),
        Some("1")
    );
    assert_eq!(request.body, Some(json!({"name": "n"})));
    let bare = config_request_of(&json!({"method": "GET", "path": "/providers", "body": null}))
        .expect("bare");
    assert!(bare.query.is_none() && bare.body.is_none());
    assert!(config_request_of(&json!({"path": "/providers"})).is_err());
    assert!(config_request_of(&json!({"method": "GET"})).is_err());
    assert!(config_request_of(&json!({"method": "GET", "path": "/p", "query": {"a": 1}})).is_err());
}

#[test]
fn origins_must_be_a_list_of_strings() {
    assert_eq!(
        origins_of(&json!({"origins": ["https://a.example", "https://b.example"]})).unwrap(),
        ["https://a.example", "https://b.example"]
    );
    assert!(origins_of(&json!({"origins": "https://a.example"})).is_err());
    assert!(origins_of(&json!({"origins": ["https://a.example", 1]})).is_err());
    assert!(origins_of(&json!({})).is_err());
}
