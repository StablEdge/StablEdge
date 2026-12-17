//! `memory_revision` 的单测：版本格式、状态解析（新包、旧包、坏回包）、查询出错。

use std::sync::Arc;

use serde_json::{json, Value};

use super::super::channel::testing::{ScriptedChannel, SERIAL};
use super::super::channel::{self, METHOD_CONFIG_REQUEST};
use super::*;

const REVISION: &str = "sha256:00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

#[test]
fn revisions_must_be_sha256_with_lowercase_hex() {
    assert!(valid_revision(REVISION));
    for bad in [
        "",
        "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
        "sha256:00112233445566778899AABBCCDDEEFF00112233445566778899aabbccddeeff",
        "sha256:00112233445566778899aabbccddeeff00112233445566778899aabbccddee",
        "sha256:00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff0",
        "sha256:0011223344556677889gaabbccddeeff00112233445566778899aabbccddeeff",
    ] {
        assert!(!valid_revision(bad), "{bad}");
    }
}

#[test]
fn a_new_core_reports_its_revision_and_the_check() {
    let body =
        json!({"active_revision": REVISION, "features": ["other", "expected_config_revision"]});
    assert_eq!(
        parse_status(&body),
        Some(MemoryCoreRevision {
            active_revision: REVISION.to_owned(),
            revision_check: true,
            attempt_cap: false,
        })
    );
    let body = json!({"active_revision": REVISION,
        "features": ["expected_config_revision", "max_upstream_attempts"]});
    let parsed = parse_status(&body).unwrap();
    assert!(parsed.revision_check && parsed.attempt_cap);
}

#[test]
fn an_old_core_without_the_feature_cannot_check() {
    for features in [None, Some(Value::Null), Some(json!([])), Some(json!(["x"]))] {
        let mut body = json!({"active_revision": REVISION});
        if let Some(features) = features {
            body["features"] = features;
        }
        let parsed = parse_status(&body).unwrap();
        assert!(!parsed.revision_check && !parsed.attempt_cap, "{body}");
    }
}

#[test]
fn unexpected_status_bodies_are_not_parsed() {
    for body in [
        json!({}),
        json!({"active_revision": 7}),
        json!({"active_revision": "sha256:abc"}),
        json!({"active_revision": REVISION, "features": "expected_config_revision"}),
    ] {
        assert_eq!(parse_status(&body), None, "{body}");
    }
}

fn install(reply: Value) -> Arc<ScriptedChannel> {
    let scripted =
        Arc::new(ScriptedChannel::new().on(METHOD_CONFIG_REQUEST, move |_| Ok(reply.clone())));
    channel::install(scripted.clone());
    scripted
}

#[tokio::test]
async fn the_status_route_is_read_once() {
    let _serial = SERIAL.lock().await;
    let scripted = install(json!({"status": 200, "body": {
        "active_revision": REVISION, "features": ["expected_config_revision"]
    }}));
    let revision = memory_core_revision().await.unwrap();
    channel::clear();
    assert!(revision.revision_check);
    let calls = scripted.calls.lock().unwrap();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].1["method"], "GET");
    assert_eq!(calls[0].1["path"], "/v1/config/status");
}

#[tokio::test]
async fn rejected_or_broken_replies_and_a_missing_core_are_errors() {
    let _serial = SERIAL.lock().await;
    channel::clear();
    assert_eq!(
        memory_core_revision().await.unwrap_err().code,
        channel::ERR_NOT_READY
    );
    install(json!({"status": 401, "body": {"error_code": "LOCAL_AUTH_FAILED"}}));
    assert_eq!(
        memory_core_revision().await.unwrap_err().code,
        ERR_QUERY_FAILED
    );
    install(json!({"status": 200, "body": {"active_revision": "bad"}}));
    assert_eq!(
        memory_core_revision().await.unwrap_err().code,
        ERR_BAD_REPLY
    );
    channel::clear();
}
