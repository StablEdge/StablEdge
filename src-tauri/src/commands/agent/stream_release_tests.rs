//! `release_and_announce` / `StreamGuard` 的回归：只在确实注销了本 session 后广播
//! `agent_thread_idle`，且广播时活动流表里已没有这条对话。
//!
//! Windows 上 `tauri::test::mock_builder` 起不来（见 `app_lifecycle::setup` 的测试），
//! 广播出口用记录器替换 `app.emit`，记录器在回调里当场查活动流表。

use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::*;
use crate::state::{
    next_stream_session_id, ActiveStreamStatus, RegisterStreamResult, StreamAbortSlot,
};

const THREAD: &str = "thread-idle";
/// 等 Drop 兜底的后台任务跑完的上限；正常在几毫秒内完成。
const DROP_SETTLE_TIMEOUT: Duration = Duration::from_secs(5);

fn slot(session_id: u64, stream_id: &str) -> StreamAbortSlot {
    let (tx, _rx) = tokio::sync::watch::channel(false);
    let (_completion_tx, completion_rx) = tokio::sync::watch::channel(false);
    StreamAbortSlot {
        session_id,
        tx,
        completion_rx,
        generation: 1,
        thread_id: THREAD.to_string(),
        stream_id: stream_id.to_string(),
        assistant_turn_id: format!("turn-{stream_id}"),
        status: ActiveStreamStatus::Streaming,
        liveness: Default::default(),
    }
}

/// 每次广播记下 payload，以及广播那一刻活动流表里还有没有这条对话。
type Seen = Arc<Mutex<Vec<(ThreadIdlePayload, bool)>>>;

fn recorder(registry: &Arc<Registry>) -> (IdleAnnouncer, Seen) {
    let seen: Seen = Arc::default();
    let (sink, registry) = (seen.clone(), registry.clone());
    let announce: IdleAnnouncer = Arc::new(move |payload: ThreadIdlePayload| {
        let still_active = registry
            .try_read()
            .expect("广播时注销用的写锁必须已释放")
            .active_streams()
            .iter()
            .any(|stream| stream.thread_id == payload.thread_id);
        sink.lock().unwrap().push((payload, still_active));
    });
    (announce, seen)
}

async fn registered(session_id: u64, stream_id: &str) -> Arc<Registry> {
    let registry = Arc::new(Registry::default());
    assert_eq!(
        registry.write().await.register(slot(session_id, stream_id)),
        RegisterStreamResult::Registered
    );
    registry
}

#[tokio::test]
async fn announces_after_the_slot_is_gone() {
    let session = next_stream_session_id();
    let registry = registered(session, "s1").await;
    let (announce, seen) = recorder(&registry);

    assert!(release_and_announce(&registry, THREAD, session, &announce).await);

    {
        // 锁只在断言块内持有，不跨下面的 await。
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 1);
        let (payload, still_active) = &seen[0];
        assert_eq!(payload.thread_id, THREAD);
        assert!(payload.released_at_ms > 0);
        assert!(!still_active, "广播时活动流表里不该还有这条对话");
    }
    assert!(registry.read().await.active_streams().is_empty());
}

#[tokio::test]
async fn does_not_announce_when_a_newer_session_owns_the_slot() {
    let old = next_stream_session_id();
    let newer = next_stream_session_id();
    let registry = registered(newer, "s2").await;
    let (announce, seen) = recorder(&registry);

    assert!(!release_and_announce(&registry, THREAD, old, &announce).await);

    assert!(
        seen.lock().unwrap().is_empty(),
        "没注销本 session 就不能广播"
    );
    assert_eq!(registry.read().await.active_streams().len(), 1);
}

#[tokio::test]
async fn released_at_is_strictly_increasing() {
    let mut last = 0;
    for index in 0..3 {
        let session = next_stream_session_id();
        let registry = registered(session, &format!("s-{index}")).await;
        let (announce, seen) = recorder(&registry);
        release_and_announce(&registry, THREAD, session, &announce).await;
        let at = seen.lock().unwrap()[0].0.released_at_ms;
        assert!(at > last, "released_at_ms 必须严格递增（{last} → {at}）");
        last = at;
    }
}

#[tokio::test]
async fn guard_drop_without_complete_releases_and_announces() {
    let session = next_stream_session_id();
    let registry = registered(session, "s3").await;
    let (announce, seen) = recorder(&registry);
    let (completion_tx, mut completion_rx) = tokio::sync::watch::channel(false);

    drop(StreamGuard::new(
        registry.clone(),
        session,
        THREAD.to_string(),
        completion_tx,
        announce,
    ));
    tokio::time::timeout(DROP_SETTLE_TIMEOUT, completion_rx.wait_for(|done| *done))
        .await
        .expect("Drop 兜底应在后台完成注销")
        .expect("completion 通道不应提前关闭");

    {
        // 锁只在断言块内持有，不跨下面的 await。
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 1);
        assert!(!seen[0].1, "广播时活动流表里不该还有这条对话");
    }
    assert!(registry.read().await.active_streams().is_empty());
}

#[tokio::test]
async fn completed_guard_drop_does_not_announce_again() {
    let session = next_stream_session_id();
    let registry = registered(session, "s4").await;
    let (announce, seen) = recorder(&registry);
    let (completion_tx, _completion_rx) = tokio::sync::watch::channel(false);

    assert!(release_and_announce(&registry, THREAD, session, &announce).await);
    let guard = StreamGuard::new(
        registry.clone(),
        session,
        THREAD.to_string(),
        completion_tx,
        announce,
    );
    guard.complete();
    drop(guard);
    tokio::task::yield_now().await;

    assert_eq!(seen.lock().unwrap().len(), 1, "正常收尾后 Drop 不再广播");
}
