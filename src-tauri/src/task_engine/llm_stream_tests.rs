use serde_json::json;

use super::*;

fn run(events: &[Value]) -> Result<LlmReply, LlmFailure> {
    let mut reply = LlmReply::default();
    for event in events {
        absorb(&mut reply, event)?;
    }
    Ok(reply)
}

#[test]
fn deltas_build_the_text_and_done_keeps_the_quota_as_is() {
    let quota = json!({"budget": "10.00", "used": "1.25", "remaining": "8.75"});
    let reply = run(&[
        json!({"type": "delta", "delta": "he"}),
        json!({"type": "thinking", "delta": "ignored"}),
        json!({"type": "delta", "delta": "llo"}),
        json!({"type": "done", "quota": quota.clone()}),
    ])
    .expect("succeeds");
    assert_eq!(reply.text, "hello");
    assert_eq!(reply.quota, Some(quota));
    assert!(!reply.accounting_pending);
}

#[test]
fn done_without_quota_means_unknown() {
    let reply = run(&[json!({"type": "done"})]).expect("succeeds");
    assert_eq!(reply.quota, None);
}

#[test]
fn accounting_unavailable_frame_is_not_a_failure() {
    let reply = run(&[
        json!({"type": "delta", "delta": "x"}),
        json!({"type": "error", "error": "usage accounting unavailable", "code": "USAGE_ACCOUNTING_UNAVAILABLE"}),
    ])
    .expect("content is complete");
    assert_eq!(reply.text, "x");
    assert!(reply.accounting_pending);
}

#[test]
fn other_error_frames_fail_with_code_and_message() {
    let failed = run(&[json!({"type": "error", "error": "boom", "code": "MODEL_HUB_TIMEOUT"})]);
    assert_eq!(
        failed,
        Err(LlmFailure::Failed("MODEL_HUB_TIMEOUT: boom".into()))
    );
    let failed = run(&[json!({"type": "error", "message": "bare"})]);
    assert_eq!(failed, Err(LlmFailure::Failed("bare".into())));
}

#[test]
fn http_errors_are_classified() {
    assert!(matches!(
        http_failure(403, r#"{"detail": "enterprise context required"}"#),
        LlmFailure::Auth(_)
    ));
    assert!(matches!(http_failure(401, ""), LlmFailure::Auth(_)));
    assert!(matches!(
        http_failure(
            503,
            r#"{"detail": {"code": "USAGE_ACCOUNTING_UNAVAILABLE", "message": "m"}}"#
        ),
        LlmFailure::AccountingUnavailable(_)
    ));
    assert_eq!(
        http_failure(
            429,
            r#"{"detail": {"code": "QUOTA_EXHAUSTED", "message": "no"}}"#
        ),
        LlmFailure::Failed("HTTP 429 QUOTA_EXHAUSTED: no".into())
    );
    assert_eq!(
        http_failure(500, "not json"),
        LlmFailure::Failed("HTTP 500".into())
    );
}

#[test]
fn lines_survive_split_chunks_and_skip_noise() {
    let mut lines = LineBuffer::default();
    let frame = "data: {\"type\":\"delta\",\"delta\":\"你好\"}\n";
    let bytes = frame.as_bytes();
    let (head, tail) = bytes.split_at(bytes.len() - 4);
    assert!(lines.push(head).is_empty());
    let events = lines.push(tail);
    assert_eq!(events, vec![json!({"type": "delta", "delta": "你好"})]);
    assert!(lines
        .push(b": ping\n\ndata: [DONE]\ndata: not json\n")
        .is_empty());
    assert!(lines.push(b"data: {\"type\":\"done\"}").is_empty());
    assert_eq!(lines.finish(), Some(json!({"type": "done"})));
}
