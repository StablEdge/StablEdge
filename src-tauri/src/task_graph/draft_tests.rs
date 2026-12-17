use serde_json::{json, Value};

use super::*;

fn segment(seq_no: i64, draft: &ChatTaskDraft) -> Value {
    json!({
        "segType": TASK_DRAFT_SEG_TYPE,
        "seqNo": seq_no,
        "metadata": segment_metadata(draft),
    })
}

fn named(name: &str) -> ChatTaskDraft {
    blank_draft(name)
}

#[test]
fn task_id_has_prefix_time_and_random_part() {
    let id = make_task_id(1_767_225_600_000);
    let rest = id.strip_prefix(TASK_ID_PREFIX).expect("prefix");
    let (time, random) = rest.split_once('_').expect("separator");
    assert_eq!(time, "mjuohs00");
    assert_eq!(random.len(), TASK_ID_RANDOM_LEN);
    assert!(random.chars().all(|c| c.is_digit(BASE36_RADIX)));
}

#[test]
fn blank_draft_has_only_anchors() {
    let draft = named("x");
    let types: Vec<&str> = draft
        .nodes
        .iter()
        .map(|n| n.data.node_type.as_str())
        .collect();
    assert_eq!(types, vec!["start", "end"]);
    assert!(draft.saved_at.is_none());
    assert!(!draft.dirty);
    assert_eq!(draft.meta.name, "x");
}

#[test]
fn read_segment_ignores_other_segments() {
    let draft = named("a");
    assert_eq!(read_segment(&segment(1, &draft)), Some(draft));
    assert!(read_segment(&json!({"segType": "text", "metadata": {}})).is_none());
    assert!(read_segment(&json!({"segType": TASK_DRAFT_SEG_TYPE, "metadata": {}})).is_none());
}

#[test]
fn book_keeps_latest_card_per_task_most_recent_first() {
    let first = named("a");
    let second = named("b");
    let mut first_later = first.clone();
    first_later.meta.name = "a2".into();
    let segments = vec![
        segment(3, &first_later),
        segment(1, &first),
        segment(2, &second),
    ];
    let book = DraftBook::from_segments(&segments);
    let names: Vec<&str> = book.drafts().iter().map(|d| d.meta.name.as_str()).collect();
    assert_eq!(names, vec!["a2", "b"]);
    assert_eq!(
        book.current().map(|d| d.task_id.as_str()),
        Some(first.task_id.as_str())
    );
    assert!(book.get(&second.task_id).is_some());
}

#[test]
fn write_moves_task_to_front() {
    let mut book = DraftBook::default();
    let a = named("a");
    let b = named("b");
    book.write(a.clone());
    book.write(b);
    book.write(a.clone());
    assert_eq!(book.current().map(|d| d.task_id.clone()), Some(a.task_id));
    assert_eq!(book.drafts().len(), 2);
}

#[test]
fn display_name_trims_and_never_is_empty() {
    assert_eq!(display_name(&named("  日报 ")), "日报");
    assert!(!display_name(&named("  ")).is_empty());
}

#[test]
fn unknown_draft_fields_survive_a_round_trip() {
    let mut value = serde_json::to_value(named("a")).expect("serialize");
    value["futureField"] = json!(1);
    value["nodes"][0]["selected"] = json!(true);
    let parsed: ChatTaskDraft = serde_json::from_value(value.clone()).expect("parse");
    assert_eq!(serde_json::to_value(parsed).expect("serialize"), value);
}
