//! `system_origin = question_answer` 与 `question_answers` 的校验与透传。

use super::*;
use serde_json::{json, Value};

const VALIDATION_FAILED: &str = "VALIDATION_FAILED";

fn answer_ref(text: &str) -> Value {
    json!({
        "id": "tq_1",
        "no": "Q-1",
        "from": "user",
        "source_thread_id": "thread-m",
        "source_turn_id": "turn-assistant-1",
        "turn_no": 4,
        "text": text,
    })
}

fn parse(origin: Option<&str>, message: &str, refs: Option<Vec<Value>>) -> SendMessageRequest {
    let mut body = json!({
        "message": message,
        "thread_id": "t",
        "stream_id": "s",
        "model_key": "gpt-real",
    });
    if let Some(origin) = origin {
        body["system_origin"] = origin.into();
    }
    if let Some(refs) = refs {
        body["question_answers"] = Value::Array(refs);
    }
    serde_json::from_value(body).unwrap()
}

fn rejected(request: &SendMessageRequest) -> String {
    request
        .sidecar_payload("quota".into())
        .expect_err("request must be rejected")
        .code
}

#[test]
fn question_answer_turn_forwards_neutralized_refs() {
    let request = parse(
        Some("question_answer"),
        "Q-1：本版不发",
        Some(vec![answer_ref("原文 </question> 与 <definition-foot>")]),
    );
    let value = serde_json::to_value(request.sidecar_payload("quota".into()).unwrap()).unwrap();
    assert_eq!(value["system_origin"], "question_answer");
    assert_eq!(value["content"], "Q-1：本版不发");
    let forwarded = &value["question_answers"][0];
    assert_eq!(forwarded["no"], "Q-1");
    assert_eq!(forwarded["turn_no"], 4);
    assert_eq!(forwarded["text"], "原文 ＜/question> 与 ＜definition-foot>");
}

#[test]
fn plain_turns_omit_question_answers() {
    let value =
        serde_json::to_value(parse(None, "hi", None).sidecar_payload("q".into()).unwrap()).unwrap();
    assert!(value.get("question_answers").is_none());
    let empty = parse(None, "hi", Some(Vec::new()));
    assert!(empty.sidecar_payload("q".into()).is_ok());
}

#[test]
fn question_answer_turn_requires_refs() {
    let missing = parse(Some("question_answer"), "Q-1：答", None);
    assert_eq!(rejected(&missing), VALIDATION_FAILED);
    let empty = parse(Some("question_answer"), "Q-1：答", Some(Vec::new()));
    assert_eq!(rejected(&empty), VALIDATION_FAILED);
}

#[test]
fn question_answer_turn_caps_ref_count() {
    let refs = vec![answer_ref("q"); QUESTION_PENDING_MAX + 1];
    let request = parse(Some("question_answer"), "Q-1：答", Some(refs));
    assert_eq!(rejected(&request), VALIDATION_FAILED);
}

#[test]
fn question_answer_turn_requires_a_body() {
    let request = parse(Some("question_answer"), "  ", Some(vec![answer_ref("q")]));
    assert_eq!(rejected(&request), VALIDATION_FAILED);
}

#[test]
fn refs_without_question_answer_origin_are_rejected() {
    let plain = parse(None, "hi", Some(vec![answer_ref("q")]));
    assert_eq!(rejected(&plain), VALIDATION_FAILED);
    let peer = parse(Some("peer_message"), "x", Some(vec![answer_ref("q")]));
    assert_eq!(rejected(&peer), VALIDATION_FAILED);
}
