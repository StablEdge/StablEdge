use serde_json::json;

use super::*;

const STREAM: &str = "task-run-1-node-1-stream";

fn absorb_all(frames: &[Value]) -> Collector {
    let mut collected = Collector::default();
    for frame in frames {
        collected.absorb(frame);
    }
    collected
}

#[test]
fn collects_text_artifacts_and_summary() {
    let collected = absorb_all(&[
        json!({ "type": "token", "content": "hello ", "stream_id": STREAM }),
        json!({ "type": "token", "content": "world", "stream_id": STREAM }),
        json!({ "type": "file_output", "file_name": "a.md", "stored_path": "outputs/a.md" }),
        json!({ "type": "harness_summary", "summary": "did it" }),
        json!({ "type": "done" }),
    ]);
    assert_eq!(collected.reply.text, "hello world");
    assert_eq!(collected.reply.summary, "did it");
    assert_eq!(collected.reply.artifacts.len(), 1);
    assert_eq!(collected.reply.artifacts[0].file_name, "a.md");
    assert_eq!(collected.reply.artifacts[0].stored_path, "outputs/a.md");
    assert!(matches!(collected.ending, Some(Ok(()))));
    assert!(!collected.transcript.is_empty());
}

#[test]
fn aborted_done_is_aborted_by_host() {
    let collected = absorb_all(&[json!({ "type": "done", "reason": "aborted" })]);
    assert!(matches!(
        collected.ending,
        Some(Err(TaskTurnFailure::AbortedByHost))
    ));
}

#[test]
fn error_frame_carries_code_when_present() {
    let collected =
        absorb_all(&[json!({ "type": "error", "code": "X_FAILED", "message": "boom" })]);
    match collected.ending {
        Some(Err(TaskTurnFailure::Stream(detail))) => assert_eq!(detail, "X_FAILED: boom"),
        _ => panic!("expected a stream failure"),
    }
    let collected = absorb_all(&[json!({ "type": "error", "message": "boom" })]);
    match collected.ending {
        Some(Err(TaskTurnFailure::Stream(detail))) => assert_eq!(detail, "boom"),
        _ => panic!("expected a stream failure"),
    }
}

#[test]
fn first_ending_wins() {
    let collected = absorb_all(&[
        json!({ "type": "error", "message": "boom" }),
        json!({ "type": "done" }),
    ]);
    assert!(matches!(
        collected.ending,
        Some(Err(TaskTurnFailure::Stream(_)))
    ));
}

#[test]
fn frames_are_filtered_by_stream() {
    assert!(of_stream(&json!({ "stream_id": STREAM }), STREAM));
    assert!(!of_stream(&json!({ "stream_id": "other" }), STREAM));
    assert!(!of_stream(&json!({}), STREAM));
}

#[test]
fn request_is_unattended_with_the_node_settings() {
    let request = request_of(&TaskTurn {
        thread_id: "task-run-1-node-1".into(),
        stream_id: STREAM.into(),
        title: "agent".into(),
        prompt: "do it".into(),
        model_key: "m1".into(),
        allowed_tools: vec!["read_file".into()],
        unattended_profile: "read-only".into(),
        enable_thinking: Some(false),
        reasoning_effort: None,
    });
    assert_eq!(request.message, "do it");
    assert_eq!(request.stream_id, STREAM);
    assert_eq!(request.assistant_turn_id.as_deref(), Some(STREAM));
    assert_eq!(request.model_key.as_deref(), Some("m1"));
    assert_eq!(request.unattended, Some(true));
    assert_eq!(request.unattended_profile.as_deref(), Some("read-only"));
    assert_eq!(request.enable_thinking, Some(false));
}
