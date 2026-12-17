//! 定时轮的 `schedule_run_id`：只随 `scheduled_task` 出现、必须无人值守，透传给 sidecar。

use serde_json::{json, Value};

use super::*;
use crate::commands::error::SerializableError;

const RUN_ID: &str = "run-1";

fn parse(body: Value) -> SendMessageRequest {
    let mut base =
        json!({ "message": "x", "thread_id": "t", "stream_id": "s", "model_key": "gpt-real" });
    if let (Some(base), Some(extra)) = (base.as_object_mut(), body.as_object()) {
        base.extend(extra.clone());
    }
    serde_json::from_value(base).unwrap()
}

fn payload(request: &SendMessageRequest) -> Result<Value, String> {
    request
        .sidecar_payload("quota".into())
        .map(|payload| serde_json::to_value(payload).unwrap())
        .map_err(|error| error.code)
}

#[test]
fn scheduled_turn_forwards_run_id() {
    let request = parse(json!({
        "system_origin": "scheduled_task",
        "schedule_run_id": RUN_ID,
        "unattended": true,
        "unattended_profile": "read-only",
    }));
    let value = payload(&request).unwrap();
    assert_eq!(value["system_origin"], "scheduled_task");
    assert_eq!(value["schedule_run_id"], RUN_ID);
    assert_eq!(value["unattended"], true);
}

#[test]
fn ordinary_turn_omits_run_id() {
    let value = payload(&parse(json!({}))).unwrap();
    assert!(value.get("schedule_run_id").is_none());
}

#[test]
fn run_id_and_scheduled_origin_must_come_together() {
    let validation = SerializableError::validation("").code;
    let stray = parse(json!({ "schedule_run_id": RUN_ID, "unattended": true }));
    assert_eq!(payload(&stray).unwrap_err(), validation);

    let missing = parse(json!({ "system_origin": "scheduled_task", "unattended": true }));
    assert_eq!(payload(&missing).unwrap_err(), validation);

    let blank = parse(json!({
        "system_origin": "scheduled_task",
        "schedule_run_id": "  ",
        "unattended": true,
    }));
    assert_eq!(payload(&blank).unwrap_err(), validation);
}

#[test]
fn scheduled_turn_must_be_unattended() {
    let attended = parse(json!({
        "system_origin": "scheduled_task",
        "schedule_run_id": RUN_ID,
    }));
    assert_eq!(
        attended.checked_schedule_run_id().unwrap_err().code,
        SerializableError::validation("").code
    );
}
