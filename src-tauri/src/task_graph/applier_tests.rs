use serde_json::{json, Map, Value};

use super::*;
use crate::task_graph::draft::blank_draft;

const CASES: &str = include_str!("../../../src/features/task/__fixtures__/graphOpCases.json");

fn cases() -> Value {
    serde_json::from_str(CASES).expect("fixture parses")
}

fn object(value: &Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap_or_default()
}

#[test]
fn base36_matches_js_to_string() {
    assert_eq!(base36(0), "0");
    assert_eq!(base36(35), "z");
    assert_eq!(base36(36), "10");
    assert_eq!(base36(1_767_225_600_000), "mjuohs00");
}

#[test]
fn fixture_steps_replay_with_same_results_and_codes() {
    let cases = cases();
    let now_ms = cases["nowMs"].as_u64().expect("nowMs");
    let mut draft = blank_draft("");
    for step in cases["steps"].as_array().expect("steps") {
        let operation = step["operation"].as_str().expect("operation");
        let args = object(&step["arguments"]);
        let outcome = apply(&draft, operation, &args, now_ms);
        if let Some(message) = step.get("error") {
            let error = outcome
                .err()
                .unwrap_or_else(|| panic!("{operation} should fail"));
            assert_eq!(Value::from(error.message), *message, "{operation}");
            assert_eq!(Value::from(error.code), step["code"], "{operation}");
            continue;
        }
        let applied = outcome.unwrap_or_else(|e| panic!("{operation}: {}", e.message));
        assert_eq!(applied.result, step["result"], "{operation}");
        if let Some(next) = applied.draft {
            draft = next;
        }
    }
    let shot = snapshot(&draft);
    let nodes: Vec<Value> = shot["nodes"]
        .as_array()
        .expect("nodes")
        .iter()
        .map(|n| json!([n["id"], n["type"]]))
        .collect();
    assert_eq!(Value::Array(nodes), cases["final"]["nodes"]);
    let edges: Vec<Value> = shot["edges"]
        .as_array()
        .expect("edges")
        .iter()
        .map(|e| json!([e["from"], e["fromPort"], e["to"], e["toPort"]]))
        .collect();
    assert_eq!(Value::Array(edges), cases["final"]["edges"]);
    for (node_id, expected) in object(&cases["final"]["configs"]) {
        let node = draft.nodes.iter().find(|n| n.id == node_id).expect("node");
        for (key, value) in object(&expected) {
            assert_eq!(node.data.config.get(&key), Some(&value), "{node_id}.{key}");
        }
    }
}

#[test]
fn snapshot_does_not_change_the_draft() {
    let draft = blank_draft("");
    let applied = apply(&draft, ops::SNAPSHOT, &Map::new(), 0).expect("snapshot");
    assert!(applied.draft.is_none());
    assert_eq!(applied.result["nodes"].as_array().map(Vec::len), Some(2));
}

#[test]
fn failed_operation_leaves_draft_untouched() {
    let draft = blank_draft("");
    let args = object(&json!({"node_id": "start"}));
    assert!(apply(&draft, ops::REMOVE_NODE, &args, 0).is_err());
    assert_eq!(draft.nodes.len(), 2);
}

#[test]
fn set_meta_keeps_fields_not_given() {
    let mut draft = blank_draft("old");
    draft.meta.description = "keep".into();
    let args = object(&json!({"schedule": {"enabled": false}}));
    let applied = apply(&draft, ops::SET_TASK_META, &args, 0).expect("meta");
    let next = applied.draft.expect("draft");
    assert_eq!(next.meta.name, "old");
    assert_eq!(next.meta.description, "keep");
    assert!(!next.meta.enabled);
}
