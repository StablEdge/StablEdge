//! `memory_usage` 的单测：行解析、逐页收行、翻页拉完与出错。

use std::sync::Arc;

use serde_json::{json, Value};

use super::super::channel::testing::{ScriptedChannel, SERIAL};
use super::super::channel::{self, METHOD_CONFIG_REQUEST};
use super::*;

const CALL: &str = "mem:call-1";

fn row(id: &str) -> Value {
    json!({
        "id": id,
        "created_at": "2026-12-15T08:30:00.000Z",
        "request_id": "req-1",
        "model_id": "deepseek-flash",
        "provider_id": "deepseek",
        "conversation_id": CALL,
        "purpose": "memory_maintenance",
        "input_tokens": 120,
        "output_tokens": 30,
        "reasoning_tokens": 5,
        "cache_creation_input_tokens": null,
        "cache_read_input_tokens": 64,
        "total_tokens": 214,
        "pricing_status": "priced",
        "currency": "CNY",
        "amount": "0.00042",
        "partial": false,
        "outcome": "success",
        "error_code": null,
        "config_revision": REVISION,
        "upstream_attempts": 2,
    })
}

const REVISION: &str = "sha256:00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

#[test]
fn call_ids_follow_the_sidecar_rule() {
    assert!(valid_call_id("mem:call-01.A_b"));
    assert!(valid_call_id(&"a".repeat(MAX_CALL_ID_BYTES)));
    for bad in [
        "",
        "has space",
        "a/b",
        "中文",
        &"a".repeat(MAX_CALL_ID_BYTES + 1),
    ] {
        assert!(!valid_call_id(bad), "{bad}");
    }
}

#[test]
fn a_row_keeps_reference_status_money_and_normalized_usage() {
    let parsed = parse_row(&row("r1")).unwrap();
    assert_eq!(parsed.id, "r1");
    assert_eq!(parsed.caller, CALL);
    assert_eq!(parsed.destination, "deepseek-flash");
    assert_eq!(parsed.provider_id.as_deref(), Some("deepseek"));
    assert!(parsed.success && parsed.priced && !parsed.partial);
    assert_eq!(parsed.error_code, None);
    assert_eq!(parsed.amount.as_deref(), Some("0.00042"));
    assert_eq!(parsed.currency.as_deref(), Some("CNY"));
    assert_eq!(parsed.config_revision.as_deref(), Some(REVISION));
    assert_eq!(parsed.upstream_attempts, Some(2));
    assert_eq!(
        parsed.usage,
        MemoryUsageTokens {
            input: 120,
            output: 30,
            reasoning: 5,
            cache_creation: 0,
            cache_read: 64,
            total: 214
        }
    );
}

#[test]
fn failed_and_unpriced_rows_are_kept_as_they_are() {
    let mut item = row("r2");
    item["outcome"] = json!("error");
    item["error_code"] = json!("UPSTREAM_TIMEOUT");
    item["partial"] = json!(true);
    item["pricing_status"] = json!("unpriced");
    item["amount"] = Value::Null;
    item["currency"] = Value::Null;
    let parsed = parse_row(&item).unwrap();
    assert!(!parsed.success && parsed.partial && !parsed.priced);
    assert_eq!(parsed.error_code.as_deref(), Some("UPSTREAM_TIMEOUT"));
    assert_eq!((parsed.amount, parsed.currency), (None, None));
}

#[test]
fn rows_written_before_the_revision_columns_have_none() {
    let mut item = row("r5");
    item.as_object_mut().unwrap().remove("config_revision");
    item["upstream_attempts"] = Value::Null;
    let parsed = parse_row(&item).unwrap();
    assert_eq!(
        (parsed.config_revision, parsed.upstream_attempts),
        (None, None)
    );
}

#[test]
fn rows_with_unknown_shapes_are_not_parsed() {
    for (key, value) in [
        ("id", Value::Null),
        ("outcome", Value::Null),
        ("amount", json!(0.5)),
        ("input_tokens", json!(-1)),
        ("output_tokens", json!("30")),
        ("partial", json!("no")),
        ("config_revision", json!(7)),
        ("upstream_attempts", json!(-1)),
        ("upstream_attempts", json!(1.5)),
        ("upstream_attempts", json!(u64::from(u32::MAX) + 1)),
    ] {
        let mut item = row("r3");
        item[key] = value;
        assert_eq!(parse_row(&item), None, "{key}");
    }
}

#[test]
fn foreign_duplicate_or_broken_rows_make_the_result_incomplete() {
    let mut other = row("r4");
    other["conversation_id"] = json!("mem:call-2");
    let mut collector = Collector::new(CALL);
    let next = collector
        .take_page(
            &json!({"items": [row("r1"), other, row("r1"), {"id": "x"}], "next_cursor": null}),
        )
        .unwrap();
    assert_eq!(next, None);
    let usage = collector.finish(true);
    assert_eq!(
        usage.rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
        ["r1"]
    );
    assert!(!usage.pages_complete);
}

#[test]
fn unexpected_page_bodies_are_errors() {
    for body in [
        json!([]),
        json!({"items": {}}),
        json!({"items": [], "next_cursor": 3}),
    ] {
        assert!(Collector::new(CALL).take_page(&body).is_err(), "{body}");
    }
}

fn install(pages: Vec<Value>) -> Arc<ScriptedChannel> {
    let scripted = Arc::new(
        ScriptedChannel::new().on(METHOD_CONFIG_REQUEST, move |params| {
            let cursor = params["query"]["cursor"].as_str().unwrap_or("0");
            let index: usize = cursor.parse().unwrap();
            Ok(pages[index].clone())
        }),
    );
    channel::install(scripted.clone());
    scripted
}

fn page(ids: &[&str], next: Option<&str>) -> Value {
    json!({"status": 200, "body": {"items": ids.iter().map(|id| row(id)).collect::<Vec<_>>(), "next_cursor": next}})
}

#[tokio::test]
async fn pages_are_followed_until_the_last_one() {
    let _serial = SERIAL.lock().await;
    let scripted = install(vec![page(&["r1"], Some("1")), page(&["r2"], None)]);
    let usage = memory_call_usage(CALL).await.unwrap();
    channel::clear();
    assert!(usage.pages_complete);
    assert_eq!(usage.rows.len(), 2);
    let calls = scripted.calls.lock().unwrap();
    assert_eq!(calls.len(), 2);
    let query = &calls[0].1["query"];
    assert_eq!(calls[0].1["method"], "GET");
    assert_eq!(calls[0].1["path"], "/v1/usage/records");
    assert_eq!(query["conversation_id"], CALL);
    assert_eq!(query["purpose"], "memory_maintenance");
    assert_eq!(calls[1].1["query"]["cursor"], "1");
}

#[tokio::test]
async fn too_many_pages_or_no_rows_are_reported_as_they_are() {
    let _serial = SERIAL.lock().await;
    let endless = (0..MAX_PAGES)
        .map(|i| page(&[], Some(&(i + 1).to_string())))
        .collect();
    install(endless);
    let usage = memory_call_usage(CALL).await.unwrap();
    assert!(!usage.pages_complete);

    install(vec![page(&[], None)]);
    let usage = memory_call_usage(CALL).await.unwrap();
    channel::clear();
    assert!(usage.pages_complete && usage.rows.is_empty());
}

#[tokio::test]
async fn bad_ids_rejected_queries_and_a_missing_core_are_errors() {
    let _serial = SERIAL.lock().await;
    channel::clear();
    assert_eq!(
        memory_call_usage("bad id").await.unwrap_err().code,
        ERR_BAD_CALL_ID
    );
    assert_eq!(
        memory_call_usage(CALL).await.unwrap_err().code,
        channel::ERR_NOT_READY
    );

    install(vec![
        json!({"status": 422, "body": {"error_code": "LITE_USAGE_QUERY_INVALID"}}),
    ]);
    assert_eq!(
        memory_call_usage(CALL).await.unwrap_err().code,
        ERR_QUERY_FAILED
    );
    channel::clear();
}
