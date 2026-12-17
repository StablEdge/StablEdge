//! `decide_pairing`：图形版与终端共用的配对决定入口。
use std::time::Duration;

use tokio::sync::oneshot;

use super::decide_pairing;
use super::SERVICE;

/// 每个用例用自己的 request_id，避免并行测试在同一张挂起表上互相干扰。
fn hold(request_id: &str) -> oneshot::Receiver<bool> {
    let (decide, decision) = oneshot::channel();
    SERVICE
        .pending
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(request_id.to_owned(), decide);
    decision
}

fn still_pending(request_id: &str) -> bool {
    SERVICE
        .pending
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains_key(request_id)
}

#[tokio::test]
async fn first_answer_wins_and_counts_once() {
    let decision = hold("decide-test-once");
    // 终端先回「允许」，图形版随后回「拒绝」：只有第一下生效。
    assert!(decide_pairing("decide-test-once", true));
    assert!(!decide_pairing("decide-test-once", false));
    assert!(!decide_pairing("decide-test-once", true));
    assert_eq!(decision.await, Ok(true));
    assert!(!still_pending("decide-test-once"));
}

#[tokio::test]
async fn reject_is_delivered() {
    let decision = hold("decide-test-reject");
    assert!(decide_pairing("decide-test-reject", false));
    assert_eq!(decision.await, Ok(false));
}

#[tokio::test]
async fn timeout_rejects_and_late_answer_is_ignored() {
    let decision = hold("decide-test-timeout");
    // 与 server.rs 的等法一致：等不到决定就按超时处理并摘掉挂起项。
    let waited = tokio::time::timeout(Duration::from_millis(20), decision).await;
    SERVICE
        .pending
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove("decide-test-timeout");
    assert!(!matches!(waited, Ok(Ok(true))), "timeout must not allow");
    assert!(waited.is_err());
    // 超时后才按下「允许」：拿不到挂起项，不算数。
    assert!(!decide_pairing("decide-test-timeout", true));
}

#[test]
fn unknown_or_abandoned_request_returns_false() {
    assert!(!decide_pairing("decide-test-unknown", true));
    let decision = hold("decide-test-dropped");
    drop(decision);
    assert!(!decide_pairing("decide-test-dropped", true));
    assert!(!still_pending("decide-test-dropped"));
}
