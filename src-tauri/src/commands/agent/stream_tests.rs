//! `stream_abort` 多流表行为级回归：把"按 stream_id 索引 + session_id 比对
//! 释放 + 精确/全量取消"的契约钉死成 lock 值，验证多线程并行流式下取消一条
//! 不影响其余在途流。E2E abort 宽限期单测在 `abort_grace.rs`。
//!
//! 本测试模块经 `stream.rs` 的 `#[cfg(test)] #[path = "stream_tests.rs"] mod` 引入，与生产逻辑
//! 分文件以保持 `stream.rs` 在体量门禁内（仅依赖 `crate::state` 的公开类型，不触及其私有项）。

use crate::commands::agent::stream_frames::{
    abort_done_event, prepare_forward_event, sidecar_http_error_event, stream_error_event,
};
use crate::state::{
    next_stream_session_id, ActiveStreamStatus, RegisterStreamResult, StreamAbortSlot,
    StreamRegistry,
};

fn sample_stream_abort_slot(
    session_id: u64,
    stream_id: &str,
    tx: tokio::sync::watch::Sender<bool>,
) -> StreamAbortSlot {
    let (_completion_tx, completion_rx) = tokio::sync::watch::channel(false);
    StreamAbortSlot {
        session_id,
        tx,
        completion_rx,
        generation: 18765,
        thread_id: "thread-1".to_string(),
        stream_id: stream_id.to_string(),
        assistant_turn_id: format!("turn-{stream_id}"),
        status: ActiveStreamStatus::Streaming,
        liveness: Default::default(),
    }
}

/// session_id 必须**单调递增**（不要求连续，但要求 strictly increasing）：
/// 同步清理 / Drop 兜底依赖它做"slot 是不是自己的"比对。
#[test]
fn next_stream_session_id_is_strictly_monotonic() {
    let a = next_stream_session_id();
    let b = next_stream_session_id();
    let c = next_stream_session_id();
    assert!(a < b, "session_id 必须严格递增（{a} → {b}）");
    assert!(b < c, "session_id 必须严格递增（{b} → {c}）");
}

/// **并行隔离核心契约**：两个 stream_id 同时在途，按其一精确取消（remove）
/// 不得动到另一条——多线程并行流式、切换 UI 不互相中断的后端基石。
#[tokio::test]
async fn different_threads_can_run_and_cancel_independently() {
    let mut registry = StreamRegistry::default();
    let (tx_a, mut rx_a) = tokio::sync::watch::channel(false);
    let (tx_b, rx_b) = tokio::sync::watch::channel(false);
    let slot_a = sample_stream_abort_slot(next_stream_session_id(), "stream-a", tx_a);
    let mut slot_b = sample_stream_abort_slot(next_stream_session_id(), "stream-b", tx_b);
    slot_b.thread_id = "thread-2".to_string();
    assert_eq!(registry.register(slot_a), RegisterStreamResult::Registered);
    assert_eq!(registry.register(slot_b), RegisterStreamResult::Registered);

    let slot_a = registry
        .cancel_by_stream("stream-a")
        .expect("stream-a 必须在表中");
    let _ = slot_a.tx.send(true);

    // A 的 receiver 收到取消，B 不受影响仍未取消、仍在表中。
    rx_a.changed().await.expect("A 应收到取消信号");
    assert!(*rx_a.borrow(), "A 必须被取消");
    assert!(!*rx_b.borrow(), "B 不得被 A 的取消波及");
    let active = registry.active_streams();
    assert_eq!(active.len(), 2);
    assert_eq!(active[0].status, ActiveStreamStatus::Cancelling);
    assert_eq!(active[1].status, ActiveStreamStatus::Streaming);
}

/// 旧 send 的同步清理按 stream_id + session_id 比对：同一 stream_id 被新
/// session 覆盖时，旧 session 的清理须为 noop（不擦掉新条）。
#[tokio::test]
async fn old_session_cleanup_does_not_clobber_same_key_new_slot() {
    let mut registry = StreamRegistry::default();
    let (tx_old, _rx_old) = tokio::sync::watch::channel(false);
    let old_session_id = next_stream_session_id();
    assert_eq!(
        registry.register(sample_stream_abort_slot(old_session_id, "stream-x", tx_old)),
        RegisterStreamResult::Registered
    );

    assert!(registry.remove_if_session("thread-1", old_session_id));
    let (tx_new, _rx_new) = tokio::sync::watch::channel(false);
    let new_session_id = next_stream_session_id();
    assert_eq!(
        registry.register(sample_stream_abort_slot(new_session_id, "stream-x", tx_new)),
        RegisterStreamResult::Registered
    );

    assert!(!registry.remove_if_session("thread-1", old_session_id));
    assert_eq!(registry.active_streams()[0].stream_id, "stream-x");
}

/// 取出 slot 后 `tx.send(true)` 仍能广播给已 clone 的 receiver——"移除即脱表
/// 但 abort 信号不丢"的支撑机制。
#[tokio::test]
async fn abort_signal_propagates_after_removing_slot() {
    let mut registry = StreamRegistry::default();
    let (tx, mut rx) = tokio::sync::watch::channel(false);
    let session_id = next_stream_session_id();
    registry.register(sample_stream_abort_slot(session_id, "stream-1", tx));
    let taken = registry
        .cancel_by_stream("stream-1")
        .expect("slot 必须存在");

    let send_result = taken.tx.send(true);
    assert!(send_result.is_ok(), "tx.send 在 remove 后仍应可用");
    rx.changed()
        .await
        .expect("rx.changed 应感知 remove 后的 send(true)");
    assert!(*rx.borrow(), "abort 信号必须被 receiver 看到 (true)");
}

/// slot 必须携带 sidecar cancel 的最小上下文。
#[tokio::test]
async fn removed_slot_keeps_cancel_context_for_direct_sidecar_cancel() {
    let mut registry = StreamRegistry::default();
    let (tx, _rx) = tokio::sync::watch::channel(false);
    registry.register(sample_stream_abort_slot(
        next_stream_session_id(),
        "stream-1",
        tx,
    ));
    let taken = registry
        .cancel_by_stream("stream-1")
        .expect("slot 必须存在");

    assert_eq!(taken.generation, 18765);
    assert_eq!(taken.thread_id, "thread-1");
    assert_eq!(taken.stream_id, "stream-1");
}

/// 全量取消（`stream_id = None` 路径）：drain 取出所有在途流。
#[tokio::test]
async fn drain_removes_all_inflight_streams() {
    let mut registry = StreamRegistry::default();
    for i in 0..3 {
        let (tx, _rx) = tokio::sync::watch::channel(false);
        let key = format!("stream-{i}");
        let mut slot = sample_stream_abort_slot(next_stream_session_id(), &key, tx);
        slot.thread_id = format!("thread-{i}");
        registry.register(slot);
    }

    let drained = registry.cancel_all();
    assert_eq!(drained.len(), 3, "drain 必须取出全部在途流");
    assert!(registry
        .active_streams()
        .iter()
        .all(|stream| stream.status == ActiveStreamStatus::Cancelling));
}

/// 自身正常路径同步清理：stream_id + session_id 匹配时移除自己那条。
#[tokio::test]
async fn cleanup_clears_own_session_by_key() {
    let mut registry = StreamRegistry::default();
    let (tx, _rx) = tokio::sync::watch::channel(false);
    let session_id = next_stream_session_id();
    registry.register(sample_stream_abort_slot(session_id, "stream-1", tx));
    assert!(registry.remove_if_session("thread-1", session_id));
    assert!(registry.active_streams().is_empty());
}

#[test]
fn same_thread_is_authoritatively_single_flight() {
    let mut registry = StreamRegistry::default();
    let (tx_a, _rx_a) = tokio::sync::watch::channel(false);
    let (tx_b, _rx_b) = tokio::sync::watch::channel(false);
    registry.register(sample_stream_abort_slot(1, "stream-a", tx_a));
    let result = registry.register(sample_stream_abort_slot(2, "stream-b", tx_b));
    assert!(
        matches!(result, RegisterStreamResult::ThreadBusy(active) if active.stream_id == "stream-a")
    );
}

#[test]
fn early_cancel_tombstone_is_consumed_at_registration() {
    let mut registry = StreamRegistry::default();
    assert!(registry.cancel_by_stream("stream-early").is_none());
    assert!(registry.has_cancel_tombstone("stream-early"));
    let (tx, _rx) = tokio::sync::watch::channel(false);
    assert_eq!(
        registry.register(sample_stream_abort_slot(1, "stream-early", tx)),
        RegisterStreamResult::CancelledBeforeRegistration
    );
    assert!(!registry.has_cancel_tombstone("stream-early"));
    assert!(registry.active_streams().is_empty());
}

#[test]
fn structured_409_error_metadata_survives_host_forwarding() {
    let source = serde_json::json!({
        "type": "error",
        "message": "Backend LLM HTTP 409: prompt cache epoch mismatch",
        "status": 409,
        "category": "dab_prompt_cache_conflict",
        "detail": "prompt cache epoch mismatch",
        "request_id": "req-409",
        "attempt_id": "attempt-1"
    });

    let (forwarded, terminal) = prepare_forward_event(source, "stream-409", "thread-409");

    assert!(terminal);
    assert_eq!(forwarded["stream_id"], "stream-409");
    assert_eq!(forwarded["status"], 409);
    assert_eq!(forwarded["category"], "dab_prompt_cache_conflict");
    assert_eq!(forwarded["detail"], "prompt cache epoch mismatch");
    assert_eq!(forwarded["request_id"], "req-409");
    assert_eq!(forwarded["attempt_id"], "attempt-1");
}

#[test]
fn fastapi_setup_error_keeps_readable_detail_and_metadata() {
    let body = serde_json::to_vec(&serde_json::json!({
        "detail": {
            "status": 422,
            "code": "image_attachment_recovery_required",
            "recoverable": true,
            "recovery_action": "reattach_images",
            "phase": "history",
            "message": "无法恢复历史图片；请求未发送给模型。"
        }
    }))
    .expect("serialize FastAPI error");

    let event = sidecar_http_error_event(422, &body, "stream-image", "thread-image");

    assert_eq!(event["type"], "error");
    assert_eq!(event["stream_id"], "stream-image");
    assert_eq!(event["stream_thread_id"], "thread-image");
    assert_eq!(event["status"], 422);
    assert_eq!(event["code"], "image_attachment_recovery_required");
    assert_eq!(event["recoverable"], true);
    assert_eq!(event["recovery_action"], "reattach_images");
    assert_eq!(event["phase"], "history");
    assert_eq!(event["message"], "无法恢复历史图片；请求未发送给模型。");
}

#[test]
fn fastapi_409_keeps_conflict_fields() {
    let body = serde_json::to_vec(&serde_json::json!({
        "detail": {
            "status": 409,
            "category": "harness_stale_revision",
            "code": "HARNESS_REVISION_CONFLICT",
            "detail": "stale Harness revision",
            "request_id": "req-local",
            "attempt_id": "attempt-local"
        }
    }))
    .expect("serialize FastAPI conflict");

    let event = sidecar_http_error_event(409, &body, "stream-409", "thread-409");

    assert_eq!(event["status"], 409);
    assert_eq!(event["category"], "harness_stale_revision");
    assert_eq!(event["code"], "HARNESS_REVISION_CONFLICT");
    assert_eq!(event["detail"], "stale Harness revision");
    assert_eq!(event["request_id"], "req-local");
    assert_eq!(event["attempt_id"], "attempt-local");
}

#[test]
fn forwarded_frame_carries_host_stream_thread_id() {
    let source = serde_json::json!({"type": "token", "content": "hi"});

    let (forwarded, terminal) = prepare_forward_event(source, "stream-a", "thread-a");

    assert!(!terminal);
    assert_eq!(forwarded["stream_id"], "stream-a");
    assert_eq!(forwarded["stream_thread_id"], "thread-a");
    assert_eq!(forwarded["content"], "hi");
}

#[test]
fn host_stream_identity_overrides_sidecar_supplied_fields() {
    let source = serde_json::json!({
        "type": "recoverable_model_failure",
        "thread_id": "thread-child",
        "stream_id": "stream-forged",
        "stream_thread_id": "thread-forged"
    });

    let (forwarded, _) = prepare_forward_event(source, "stream-a", "thread-a");

    assert_eq!(forwarded["stream_id"], "stream-a");
    assert_eq!(forwarded["stream_thread_id"], "thread-a");
    // sidecar 自己的 thread_id（可能是子线程）不动。
    assert_eq!(forwarded["thread_id"], "thread-child");
}

#[test]
fn host_synthesized_terminal_frames_carry_thread() {
    let done = abort_done_event("stream-a", "thread-a");
    assert_eq!(done["type"], "done");
    assert_eq!(done["reason"], "aborted");
    assert_eq!(done["stream_id"], "stream-a");
    assert_eq!(done["stream_thread_id"], "thread-a");

    let error = stream_error_event("stream-a", "thread-a", "eof");
    assert_eq!(error["type"], "error");
    assert_eq!(error["message"], "eof");
    assert_eq!(error["code"], "UPSTREAM_DISCONNECT");
    assert_eq!(error["retryable"], true);
    assert_eq!(error["stream_id"], "stream-a");
    assert_eq!(error["stream_thread_id"], "thread-a");
}
