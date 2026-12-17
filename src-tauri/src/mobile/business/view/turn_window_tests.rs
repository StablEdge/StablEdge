use std::collections::HashMap;

use serde_json::{json, Value};

use super::super::messages::message_window;
use super::super::ThreadInput;
use super::*;

fn user(id: &str, seq: i64, content: &str) -> Value {
    json!({"id": id, "turnId": id, "seqNo": seq, "role": "user", "segType": "user", "content": content})
}

fn answer(id: &str, seq: i64, content: &str) -> Value {
    json!({"id": id, "turnId": "t", "seqNo": seq, "role": "assistant", "segType": "assistant_final", "content": content})
}

fn input(segments: Vec<Value>) -> ThreadInput {
    let mut input = ThreadInput::default();
    input.meta.id = "c".to_owned();
    input.segments = segments;
    input
}

fn ids(value: &Value) -> Vec<String> {
    value["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["id"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn outline_title_drops_file_markers_and_reports_the_attachment_kind() {
    let source = OutlineSource {
        id: "t-1",
        seq: 4,
        at: 9,
        content: "  看看   这张图\n<file:f1|a.png|C:/a.png>  ",
        source: SOURCE_USER,
        model_key: Some("m"),
        ..OutlineSource::default()
    };
    let item = outline_item(&source, &HashMap::new());
    assert_eq!(item.title, "看看 这张图");
    assert_eq!(item.attachment, Some("image"));
    assert_eq!(item.model_key.as_deref(), Some("m"));
    assert_eq!(item.source_name, None);
}

#[test]
fn outline_maps_other_system_origins_to_system_and_names_peers() {
    let wake = OutlineSource {
        source: "scheduled_wake",
        ..OutlineSource::default()
    };
    assert_eq!(outline_item(&wake, &HashMap::new()).source, SOURCE_SYSTEM);
    let peer = OutlineSource {
        source: SOURCE_PEER,
        peer_title: Some("维护者"),
        ..OutlineSource::default()
    };
    let item = outline_item(&peer, &HashMap::new());
    assert_eq!(item.source_name.as_deref(), Some("维护者"));
    let long = "字".repeat(300);
    let clipped = outline_item(
        &OutlineSource {
            content: &long,
            ..OutlineSource::default()
        },
        &HashMap::new(),
    );
    assert_eq!(clipped.title.chars().count(), OUTLINE_TITLE_LIMIT);
}

#[test]
fn a_turn_keeps_its_user_segment_first_and_flags_running() {
    let thread = input(vec![user("u", 1, "q"), answer("a", 2, "done")]);
    let head = TurnHead {
        id: "u".to_owned(),
        seq: 1,
        at: 5,
        running: true,
    };
    let turn = turn_value(
        &thread,
        head,
        (Texts::default(), None),
        &HashMap::new(),
        44 * 1024,
    );
    assert_eq!(ids(&turn), ["u", "a"]);
    assert_eq!(turn["running"], true);
    assert!(turn.get("truncated").is_none());
}

#[test]
fn an_oversized_turn_keeps_the_user_segment_and_the_newest_reply() {
    let mut segments = vec![user("u", 1, "q")];
    for n in 0..20 {
        segments.push(answer(&format!("a{n}"), 2 + n, &"x".repeat(3000)));
    }
    let thread = input(segments);
    let turn = turn_value(
        &thread,
        TurnHead::default(),
        (Texts::default(), None),
        &HashMap::new(),
        20_000,
    );
    let kept = ids(&turn);
    assert_eq!(kept.first().map(String::as_str), Some("u"));
    assert_eq!(kept.last().map(String::as_str), Some("a19"));
    assert!(kept.len() < 21);
    assert_eq!(turn["truncated"], true);
}

/// 加回的用户段也算在预算里：用户段很长时整轮仍不超预算（12-09 大对话回执超 64 KiB）。
#[test]
fn the_kept_user_segment_counts_against_the_budget() {
    let mut segments = vec![user("u", 1, &"问".repeat(3000))];
    for n in 0..20 {
        segments.push(answer(&format!("a{n}"), 2 + n, &"x".repeat(3000)));
    }
    let budget = 20_000;
    let turn = turn_value(
        &input(segments),
        TurnHead::default(),
        (Texts::default(), None),
        &HashMap::new(),
        budget,
    );
    assert_eq!(ids(&turn).first().map(String::as_str), Some("u"));
    let size = serde_json::to_vec(&turn).unwrap().len();
    assert!(size <= budget, "{size}");
}

#[test]
fn legacy_window_keeps_only_the_recent_turns() {
    let mut segments = Vec::new();
    for n in 0..8 {
        segments.push(user(&format!("u{n}"), n * 2, "q"));
        segments.push(answer(&format!("a{n}"), n * 2 + 1, "a"));
    }
    let input = input(segments);
    let thread = Thread::new(&input);
    assert_eq!(recent_turns_from(&thread.segments, LEGACY_RECENT_TURNS), 4);
    let (messages, more) = message_window(&thread, &HashMap::new());
    assert!(more);
    assert_eq!(messages.first().map(Message::id), Some("u2"));
    assert_eq!(messages.last().map(Message::id), Some("a7"));
}

#[test]
fn short_threads_are_not_cut() {
    let input = input(vec![user("u", 1, "q"), answer("a", 2, "a")]);
    let thread = Thread::new(&input);
    assert_eq!(recent_turns_from(&thread.segments, LEGACY_RECENT_TURNS), 0);
    assert!(!message_window(&thread, &HashMap::new()).1);
}
