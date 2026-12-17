//! 读与 TS `src/entities/chat/finalReply.test.ts` 共用的夹具，两边规则不许漂移。

use super::*;
use serde_json::Value;

const VECTORS: &str = include_str!("../../../protocol/recall-v1/final-reply-vectors.json");

fn cases() -> Vec<Value> {
    let all: Value = serde_json::from_str(VECTORS).expect("final-reply-vectors.json");
    all["cases"].as_array().expect("cases").clone()
}

fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .expect("string array")
        .iter()
        .map(|item| item.as_str().expect("string").to_string())
        .collect()
}

#[test]
fn vectors_cover_required_scenarios() {
    let names: Vec<String> = cases()
        .iter()
        .map(|case| case["name"].as_str().expect("name").to_string())
        .collect();
    for prefix in ["a_", "b_", "c_", "d_", "e_", "f_"] {
        assert!(
            names.iter().any(|name| name.starts_with(prefix)),
            "missing {prefix}"
        );
    }
}

#[test]
fn vectors_interim_flags_match() {
    for case in cases() {
        let segments = case["segments"].as_array().expect("segments");
        let facts: Vec<SegmentFacts<'_>> = segments.iter().map(SegmentFacts::from_value).collect();
        let interim: Vec<String> = segments
            .iter()
            .zip(interim_flags(&facts))
            .filter(|(_, flag)| *flag)
            .map(|(segment, _)| segment["id"].as_str().expect("id").to_string())
            .collect();
        assert_eq!(
            interim,
            strings(&case["interim_ids"]),
            "case {}",
            case["name"]
        );
    }
}

#[test]
fn vectors_final_text_match() {
    for case in cases() {
        let segments = case["segments"].as_array().expect("segments");
        let root = case["root_turn_id"].as_str().expect("root");
        assert_eq!(
            turn_final_reply_text(segments, root),
            case["final_text"].as_str().expect("final_text"),
            "case {}",
            case["name"]
        );
    }
}

#[test]
fn stream_root_strips_only_numeric_run_suffix() {
    assert_eq!(stream_root("turn-a1-run-2"), "turn-a1");
    assert_eq!(stream_root("turn-a1"), "turn-a1");
    assert_eq!(stream_root("turn-a1-run-x"), "turn-a1-run-x");
    assert_eq!(stream_root("turn-a1-steer-1"), "turn-a1-steer-1");
    assert!(is_turn_of_stream("turn-a1-run-1", "turn-a1"));
    assert!(!is_turn_of_stream("turn-a1-steer-1", "turn-a1"));
    assert!(!is_turn_of_stream("", "turn-a1"));
}
