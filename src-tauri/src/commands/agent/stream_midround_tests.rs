//! 宿主轮中送达补写：观察送达帧、终止帧并入清单（按 delivery_id 去重）、查询结果解析。

use serde_json::{json, Value};

use super::super::constants::sse;
use super::super::generated_midround_delivery::{
    MidRoundDeliveryEvent, MidRoundDeliveryLedger, MidRoundDeliveryOrigin, SCHEMA_VERSION,
};
use super::{
    merge_into, parse_ledger, peer_steer_ids, valid_delivery, MidRoundLedger, DELIVERY_FRAME_TYPE,
    LEDGER_FIELD, ORIGIN_PEER_MESSAGE,
};

const STREAM: &str = "stream-mr";
const THREAD: &str = "thread-mr";

fn delivery(id: &str) -> Value {
    json!({
        "type": DELIVERY_FRAME_TYPE,
        "schema_version": SCHEMA_VERSION,
        "delivery_id": id,
        "system_origin": "subagent_results",
        "content": format!("结论 {id}"),
        "model_content": format!("<m>结论 {id}</m>"),
        "worker_ids": ["w1"],
    })
}

/// 跨对话插话的送达帧：`delivery_id` 是宿主认领 id，带气泡用的信件视图。
fn peer_delivery(id: &str) -> Value {
    json!({
        "type": DELIVERY_FRAME_TYPE,
        "schema_version": SCHEMA_VERSION,
        "delivery_id": id,
        "system_origin": ORIGIN_PEER_MESSAGE,
        "content": "停一下，方向不对",
        "model_content": "<definition-foot>peer_message: …</definition-foot>",
        "worker_ids": [],
        "peer_messages": [{
            "id": "pm_1",
            "chain_id": "chain_1",
            "from_thread_id": "thread-a",
            "from_title": "维护者",
            "from_workspace_uuid": null,
            "to_thread_id": THREAD,
            "in_reply_to": null,
            "hop": 0,
            "body": "停一下，方向不对",
            "created_at_ms": 1,
        }],
    })
}

fn ids(event: &Value) -> Vec<String> {
    event
        .get(LEDGER_FIELD)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.get("delivery_id").and_then(Value::as_str))
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

#[test]
fn protocol_names_lock_values() {
    let ledger = serde_json::to_value(MidRoundDeliveryLedger {
        midround_deliveries: Vec::new(),
    })
    .expect("serialize ledger");
    assert!(ledger.get(LEDGER_FIELD).is_some());
    assert_eq!(
        serde_json::to_value(MidRoundDeliveryEvent::MidroundDeliveryApplied).expect("event"),
        json!(DELIVERY_FRAME_TYPE)
    );
}

#[test]
fn forwarded_delivery_is_observed_and_still_gets_host_identity() {
    let mut ledger = MidRoundLedger::new(STREAM, THREAD);
    let (event, terminal) = ledger.forward(delivery("d1"));
    assert!(!terminal);
    assert_eq!(event[sse::STREAM_ID_FIELD], json!(STREAM));
    assert_eq!(event[sse::STREAM_THREAD_ID_FIELD], json!(THREAD));
    assert_eq!(ledger.observed, vec![delivery("d1")]);
    // 同一条重复转发只记一次。
    ledger.forward(delivery("d1"));
    assert_eq!(ledger.observed.len(), 1);
}

#[test]
fn invalid_or_unrelated_frames_are_not_observed() {
    let mut ledger = MidRoundLedger::new(STREAM, THREAD);
    let mut blank = delivery("d1");
    blank["delivery_id"] = json!(" ");
    ledger.forward(blank);
    let mut unknown = delivery("d2");
    unknown["system_origin"] = json!("mystery_origin");
    ledger.forward(unknown);
    ledger.forward(json!({ "type": "token", "content": "hi" }));
    assert!(ledger.observed.is_empty());
}

#[test]
fn terminal_frame_merges_observed_without_duplicates() {
    let mut ledger = MidRoundLedger::new(STREAM, THREAD);
    ledger.forward(delivery("d1"));
    ledger.forward(delivery("d2"));
    let done = json!({ "type": sse::DONE_TYPE, LEDGER_FIELD: [delivery("d2"), delivery("d3")] });
    let (event, terminal) = ledger.forward(done);
    assert!(terminal);
    assert_eq!(ids(&event), vec!["d2", "d3", "d1"]);
}

#[test]
fn terminal_frame_without_deliveries_gets_no_field() {
    let mut ledger = MidRoundLedger::new(STREAM, THREAD);
    let (event, terminal) = ledger.forward(json!({ "type": sse::ERROR_TYPE, "message": "x" }));
    assert!(terminal);
    assert!(event.get(LEDGER_FIELD).is_none());
}

#[test]
fn delivery_frame_with_host_fields_is_still_valid() {
    let mut raw = delivery("d1");
    raw[sse::STREAM_ID_FIELD] = json!(STREAM);
    raw[sse::STREAM_THREAD_ID_FIELD] = json!(THREAD);
    assert_eq!(valid_delivery(&raw), Some(delivery("d1")));
}

#[test]
fn ledger_response_is_parsed_and_filtered() {
    let mut bad = delivery("bad");
    bad["content"] = json!("");
    let data = json!({ LEDGER_FIELD: [delivery("d1"), bad, { "delivery_id": "x" }] });
    assert_eq!(parse_ledger(data), vec![delivery("d1")]);
    assert!(parse_ledger(Value::Null).is_empty());
    assert!(parse_ledger(json!({ LEDGER_FIELD: [], "extra": 1 })).is_empty());
}

#[test]
fn peer_origin_value_is_locked_to_the_protocol() {
    assert_eq!(
        serde_json::to_value(MidRoundDeliveryOrigin::PeerMessage).expect("origin"),
        json!(ORIGIN_PEER_MESSAGE)
    );
}

#[test]
fn peer_delivery_frame_is_valid_and_observed() {
    let mut ledger = MidRoundLedger::new(STREAM, THREAD);
    assert_eq!(
        valid_delivery(&peer_delivery("psteer_1")),
        Some(peer_delivery("psteer_1"))
    );
    ledger.forward(peer_delivery("psteer_1"));
    assert_eq!(ledger.observed, vec![peer_delivery("psteer_1")]);
    let mut bad = peer_delivery("psteer_2");
    bad["peer_messages"][0]["id"] = json!("");
    assert_eq!(valid_delivery(&bad), None, "letter views are validated too");
}

#[test]
fn peer_steer_ids_come_from_the_frame_and_the_terminal_ledger() {
    let single = peer_steer_ids(&peer_delivery("psteer_1"));
    assert_eq!(single, vec!["psteer_1"]);
    assert!(
        peer_steer_ids(&delivery("d1")).is_empty(),
        "subagent results are not peer claims"
    );
    let done = json!({
        "type": sse::DONE_TYPE,
        LEDGER_FIELD: [delivery("d1"), peer_delivery("psteer_2"), peer_delivery("psteer_3")],
    });
    assert_eq!(peer_steer_ids(&done), vec!["psteer_2", "psteer_3"]);
    let token = json!({ "type": "token", "system_origin": "peer_message", "delivery_id": "p" });
    assert!(
        peer_steer_ids(&token).is_empty(),
        "only delivery frames count"
    );
}

#[test]
fn synthesized_frame_merges_fetched_then_observed() {
    let mut event = json!({ "type": sse::DONE_TYPE, sse::REASON_FIELD: sse::ABORTED_REASON });
    merge_into(&mut event, &[delivery("d1"), delivery("d2")]);
    merge_into(&mut event, &[delivery("d2"), delivery("d3")]);
    assert_eq!(ids(&event), vec!["d1", "d2", "d3"]);
    let mut empty = json!({ "type": sse::DONE_TYPE });
    merge_into(&mut empty, &[]);
    assert!(empty.get(LEDGER_FIELD).is_none());
}
