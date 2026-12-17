use serde_json::{json, Value};

use super::super::headless_frames::consume_event;
use super::*;

/// 与图形版 `streamWorkers.fixture.test.ts` 共用的对拍样例。
const FIXTURE: &str = include_str!("../../../../tests/fixtures/team/worker_group.json");

fn run(frames: &[Value]) -> TurnTranscript {
    let mut transcript = TurnTranscript::default();
    for frame in frames {
        consume_event(frame, &mut transcript);
    }
    transcript
}

#[test]
fn worker_frames_build_the_same_segment_as_the_gui() {
    let fixture: Value = serde_json::from_str(FIXTURE).unwrap();
    let frames = fixture["frames"].as_array().unwrap();
    let transcript = run(frames);
    let groups: Vec<&TurnSegment> = transcript
        .segments()
        .iter()
        .filter(|segment| segment.seg_type == SEG_WORKER_GROUP)
        .collect();
    assert_eq!(groups.len(), 1);
    let expected = &fixture["segment"];
    assert_eq!(groups[0].seg_type, expected["segType"].as_str().unwrap());
    assert_eq!(groups[0].content, expected["content"].as_str().unwrap());
    assert_eq!(groups[0].metadata.as_ref(), Some(&expected["metadata"]));
}

#[test]
fn user_continuations_and_strays_leave_no_card() {
    let transcript = run(&[
        json!({"type": "worker_spawned", "worker_id": "w1", "source": "user"}),
        json!({"type": "worker_done", "worker_id": "w9", "success": true}),
    ]);
    assert!(transcript.segments().is_empty());
}

#[test]
fn group_is_done_only_when_every_worker_settled() {
    let transcript = run(&[
        json!({"type": "worker_spawned", "worker_id": "w1"}),
        json!({"type": "worker_spawned", "worker_id": "w2"}),
        json!({"type": "worker_done", "worker_id": "w1", "success": false}),
    ]);
    let meta = transcript.segments()[0].metadata.clone().unwrap();
    assert_eq!(meta["workerGroup"]["allDone"], json!(false));
    assert_eq!(meta["workerGroup"]["workers"][0]["status"], json!("error"));
    let cancelled = run(&[
        json!({"type": "worker_spawned", "worker_id": "w1"}),
        json!({"type": "worker_done", "worker_id": "w1", "cancelled": true}),
    ]);
    let meta = cancelled.segments()[0].metadata.clone().unwrap();
    assert_eq!(meta["workerGroup"]["allDone"], json!(true));
    assert_eq!(
        meta["workerGroup"]["workers"][0]["status"],
        json!("cancelled")
    );
}
