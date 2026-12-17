//! headless 轮中送达落段：送达帧、收尾帧清单、断流账本三路按 delivery_id 只落一段。

use serde_json::{json, Value};

use super::super::generated_midround_delivery::SCHEMA_VERSION;
use super::super::headless_transcript::{TurnTranscript, SEG_FINAL};
use super::super::stream_midround::{DELIVERY_FRAME_TYPE, LEDGER_FIELD};
use super::{absorb, absorb_all};
use crate::commands::storage::channel_midround::delivery_id_of;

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

fn delivered(transcript: &TurnTranscript) -> Vec<&str> {
    transcript
        .segments()
        .iter()
        .filter_map(delivery_id_of)
        .collect()
}

#[test]
fn a_delivery_frame_becomes_a_user_segment_in_place() {
    let mut transcript = TurnTranscript::default();
    transcript.push_text(SEG_FINAL, "先回一句");
    absorb(&mut transcript, &delivery("d1"));
    transcript.push_text(SEG_FINAL, "结论");
    let shape: Vec<_> = transcript
        .segments()
        .iter()
        .map(|segment| (segment.seg_type, segment.content.as_str()))
        .collect();
    assert_eq!(
        shape,
        vec![
            (SEG_FINAL, "先回一句"),
            ("user", "结论 d1"),
            (SEG_FINAL, "结论")
        ]
    );
    let metadata = transcript.segments()[1]
        .metadata
        .as_ref()
        .expect("metadata");
    assert_eq!(metadata["systemOrigin"], "subagent_results");
    assert_eq!(metadata["modelContent"], "<m>结论 d1</m>");
    assert!(transcript.should_flush(), "送达段要立刻落库");
}

#[test]
fn a_host_forwarded_frame_with_identity_fields_is_still_absorbed() {
    let mut frame = delivery("d1");
    frame["stream_id"] = json!("stream-1");
    frame["stream_thread_id"] = json!("thread-1");
    let mut transcript = TurnTranscript::default();
    absorb(&mut transcript, &frame);
    assert_eq!(delivered(&transcript), vec!["d1"]);
}

#[test]
fn the_terminal_ledger_backfills_only_missing_deliveries() {
    let mut transcript = TurnTranscript::default();
    absorb(&mut transcript, &delivery("d1"));
    transcript.push_text(SEG_FINAL, "答");
    // d2 的帧丢在途中；收尾帧的清单把 d1、d2 都带上。
    let done = json!({ "type": "done", LEDGER_FIELD: [delivery("d1"), delivery("d2")] });
    absorb(&mut transcript, &done);
    assert_eq!(delivered(&transcript), vec!["d1", "d2"]);
    // 补写的段落在末尾。
    assert_eq!(
        delivery_id_of(transcript.segments().last().unwrap()),
        Some("d2")
    );
}

#[test]
fn absorbing_the_same_delivery_again_is_a_no_op() {
    let mut transcript = TurnTranscript::default();
    absorb(&mut transcript, &delivery("d1"));
    absorb(&mut transcript, &delivery("d1"));
    absorb_all(&mut transcript, &[delivery("d1"), delivery("d1")]);
    assert_eq!(delivered(&transcript), vec!["d1"]);
    assert_eq!(transcript.segments().len(), 1);
}

#[test]
fn invalid_or_unrelated_items_are_ignored() {
    let mut transcript = TurnTranscript::default();
    let mut blank = delivery("x");
    blank["delivery_id"] = json!("  ");
    let mut wrong_version = delivery("v");
    wrong_version["schema_version"] = json!(SCHEMA_VERSION + 1);
    absorb_all(
        &mut transcript,
        &[
            blank,
            wrong_version,
            json!({ "type": "token", "content": "字" }),
            json!("str"),
        ],
    );
    absorb(
        &mut transcript,
        &json!({ "type": "done", LEDGER_FIELD: "not-a-list" }),
    );
    assert!(transcript.is_empty());
}
