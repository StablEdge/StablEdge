use std::time::Duration;

use serde_json::json;

use super::super::ack::code;
use super::*;
use crate::kb_client::signed_out_for_tests;

/// 前端 bridgeKbErrors.ts `KB_SIGNED_OUT` 的说明。
const SIGNED_OUT_MESSAGE: &str = "电脑上没有登录云端账号";

#[test]
fn kb_frames_cover_reads_and_writes_only() {
    for kind in KB_READ_TYPES.iter().chain(KB_WRITE_TYPES.iter()) {
        assert!(is_kb(kind), "{kind}");
    }
    assert!(!is_kb("kb.unknown"));
    assert!(!is_kb("message.send"));
    assert!(!is_kb("file.download.begin"));
}

#[tokio::test]
async fn signed_out_reads_and_writes_answer_like_the_window() {
    let client = signed_out_for_tests();
    for kind in [KB_READ_TYPES[0], KB_WRITE_TYPES[0]] {
        let fail = handle_with(&client, kind, &json!({}))
            .await
            .expect_err(kind);
        assert_eq!(fail.code, code::DESKTOP_UNAVAILABLE, "{kind}");
        assert_eq!(fail.message, SIGNED_OUT_MESSAGE, "{kind}");
        assert!(fail.internal.is_some_and(|c| c.starts_with("KB_CLIENT_")));
    }
}

#[tokio::test]
async fn unknown_kb_frames_are_bad_requests_before_the_sign_in_check() {
    let fail = handle_with(&signed_out_for_tests(), "kb.unknown", &json!({}))
        .await
        .expect_err("unknown");
    assert_eq!(fail.code, code::BAD_REQUEST);
    assert_eq!(fail.message, "unsupported");
}

/// 测试里的截止时间：远小于真实的 [`FRAME_DEADLINE`]，永不完成的调用很快就超时。
const TEST_DEADLINE: Duration = Duration::from_millis(5);

#[tokio::test]
async fn calls_past_the_deadline_answer_unreachable() {
    let never = std::future::pending::<Result<(), KbAckError>>();
    let fail = within(TEST_DEADLINE, never).await.expect_err("deadline");
    let expected = KbClient::deadline_exceeded();
    assert_eq!(fail.code, expected.code);
    assert_eq!(fail.code, code::DESKTOP_UNAVAILABLE);
    assert_eq!(fail.internal, Some(expected.host_code));
}

#[tokio::test]
async fn calls_inside_the_deadline_pass_their_body_through() {
    let fast = async { Ok::<Value, KbAckError>(json!({ "items": [] })) };
    assert_eq!(within_deadline(fast).await, Ok(json!({ "items": [] })));
}
