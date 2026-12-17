//! 撞槽判活回收回归（Q-286-3）：
//! - 已死的旧槽回收后新一轮能注册，旧任务收到中止信号；
//! - 活着的旧槽原样拒收；疑似僵死的先中止、等清理再回收；
//! - 回收后最多重新注册一次，不会连环回收；
//! - 旧任务晚到的注销删不到新槽；
//! - 旧任务恢复后在发 sidecar 请求前的中止检查、终结帧后限时等 EOF 不能被删掉。

use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::*;
use crate::ipc::payloads::ThreadIdlePayload;
use crate::state::{next_stream_session_id, ActiveStreamStatus, StreamLiveness};

const THREAD: &str = "thread-reclaim";
const GENERATION: u64 = 1;
/// 模拟旧任务收到中止后完成收尾的上限；正常几毫秒。
const OLD_TASK_SETTLE: Duration = Duration::from_secs(2);

struct Old {
    slot: StreamAbortSlot,
    abort_rx: tokio::sync::watch::Receiver<bool>,
    completion_tx: tokio::sync::watch::Sender<bool>,
}

fn old_slot(stream_id: &str, liveness: StreamLiveness) -> Old {
    let (tx, abort_rx) = tokio::sync::watch::channel(false);
    let (completion_tx, completion_rx) = tokio::sync::watch::channel(false);
    let slot = StreamAbortSlot {
        session_id: next_stream_session_id(),
        tx,
        completion_rx,
        generation: GENERATION,
        thread_id: THREAD.to_string(),
        stream_id: stream_id.to_string(),
        assistant_turn_id: format!("turn-{stream_id}"),
        status: ActiveStreamStatus::Streaming,
        liveness: Arc::new(liveness),
    };
    Old {
        slot,
        abort_rx,
        completion_tx,
    }
}

fn counter() -> (IdleAnnouncer, Arc<Mutex<usize>>) {
    let seen = Arc::new(Mutex::new(0usize));
    let sink = seen.clone();
    let announce: IdleAnnouncer = Arc::new(move |_payload: ThreadIdlePayload| {
        *sink.lock().unwrap() += 1;
    });
    (announce, seen)
}

async fn active_stream_ids(registry: &Registry) -> Vec<String> {
    let streams = registry.read().await.active_streams();
    streams.into_iter().map(|view| view.stream_id).collect()
}

#[tokio::test]
async fn dead_slot_is_reclaimed_and_new_turn_registers() {
    let registry = Registry::default();
    let old = old_slot("stream-old", StreamLiveness::default());
    let old_rx = old.abort_rx.clone();
    registry.write().await.register(old.slot.clone());
    old.completion_tx.send(true).unwrap(); // 收尾已完成、只差注销

    let (announce, seen) = counter();
    let fresh = old_slot("stream-new", StreamLiveness::default());
    let result = register_or_reclaim(&registry, fresh.slot, &announce).await;

    assert_eq!(result, RegisterStreamResult::Registered);
    assert_eq!(active_stream_ids(&registry).await, vec!["stream-new"]);
    assert_eq!(*seen.lock().unwrap(), 1, "回收旧槽要广播一次空闲");
    assert!(*old_rx.borrow(), "回收前必须给旧任务发中止信号");
    drop(old.abort_rx);
}

#[tokio::test]
async fn alive_slot_is_still_rejected() {
    let registry = Registry::default();
    let old = old_slot("stream-old", StreamLiveness::default());
    registry.write().await.register(old.slot.clone());

    let (announce, seen) = counter();
    let fresh = old_slot("stream-new", StreamLiveness::default());
    let result = register_or_reclaim(&registry, fresh.slot, &announce).await;

    assert!(
        matches!(result, RegisterStreamResult::ThreadBusy(ref active) if active.stream_id == "stream-old")
    );
    assert_eq!(active_stream_ids(&registry).await, vec!["stream-old"]);
    assert_eq!(*seen.lock().unwrap(), 0);
    assert!(!*old.abort_rx.borrow(), "活着的旧流不能被中止");
}

#[tokio::test]
async fn stale_slot_is_aborted_then_reclaimed() {
    let registry = Registry::default();
    let old = old_slot("stream-old", StreamLiveness::aged_for_tests(20_000, true));
    registry.write().await.register(old.slot.clone());
    // 旧任务：看到中止就报收尾完成，但卡住不注销（模拟收尾写库被锁）。
    let mut abort_rx = old.abort_rx.clone();
    let completion_tx = old.completion_tx.clone();
    let old_task = tokio::spawn(async move {
        while !*abort_rx.borrow() {
            abort_rx.changed().await.unwrap();
        }
        completion_tx.send(true).unwrap();
    });

    let (announce, _seen) = counter();
    let fresh = old_slot("stream-new", StreamLiveness::default());
    let result = register_or_reclaim(&registry, fresh.slot, &announce).await;

    tokio::time::timeout(OLD_TASK_SETTLE, old_task)
        .await
        .expect("旧任务应收到中止")
        .unwrap();
    assert_eq!(result, RegisterStreamResult::Registered);
    assert_eq!(active_stream_ids(&registry).await, vec!["stream-new"]);
}

#[tokio::test]
async fn reclaim_registers_at_most_once() {
    let registry = Arc::new(Registry::default());
    let old = old_slot("stream-old", StreamLiveness::default());
    registry.write().await.register(old.slot.clone());
    drop(old.abort_rx); // 旧任务已不在

    // 回收后、重注册前插进来第三方，而且它本身也是死槽：若实现会循环回收，就会把它也删掉。
    let intruder = old_slot("stream-intruder", StreamLiveness::default());
    let intruder_slot = Mutex::new(Some(intruder.slot.clone()));
    drop(intruder.abort_rx);
    let sink = registry.clone();
    let announce: IdleAnnouncer = Arc::new(move |_payload: ThreadIdlePayload| {
        if let Some(slot) = intruder_slot.lock().unwrap().take() {
            sink.try_write().expect("广播前写锁已释放").register(slot);
        }
    });

    let fresh = old_slot("stream-new", StreamLiveness::default());
    let result = register_or_reclaim(&registry, fresh.slot, &announce).await;

    assert!(
        matches!(result, RegisterStreamResult::ThreadBusy(ref active) if active.stream_id == "stream-intruder")
    );
    assert_eq!(active_stream_ids(&registry).await, vec!["stream-intruder"]);
}

#[tokio::test]
async fn late_release_of_reclaimed_session_keeps_new_slot() {
    let registry = Registry::default();
    let old = old_slot("stream-old", StreamLiveness::default());
    let old_session = old.slot.session_id;
    registry.write().await.register(old.slot.clone());
    drop(old.abort_rx);

    let (announce, seen) = counter();
    let fresh = old_slot("stream-new", StreamLiveness::default());
    register_or_reclaim(&registry, fresh.slot, &announce).await;
    let late = release_and_announce(&registry, THREAD, old_session, &announce).await;

    assert!(!late, "旧任务晚到的注销不能删掉新槽");
    assert_eq!(active_stream_ids(&registry).await, vec!["stream-new"]);
    assert_eq!(*seen.lock().unwrap(), 1);
}

/// 被强制回收的旧任务若卡在开轮读写库（不可中止）之后才恢复，必须在发 sidecar 请求前
/// 看到中止并退出，否则它会去 sidecar 注册、把新一轮顶掉。回收已保证先发中止信号
/// （见 `dead_slot_is_reclaimed_and_new_turn_registers`），这里锁住读取侧的检查位置。
#[test]
fn stream_checks_abort_after_credentials_before_sidecar_request() {
    let source = include_str!("stream.rs");
    let credentials = source
        .find("ensure_credentials_available(state)")
        .expect("stream.rs 应在开轮时检查凭据");
    let request = source
        .find("sidecar_routes::AGENT_STREAM")
        .expect("stream.rs 应向 sidecar 发流式请求");
    let between = &source[credentials..request];
    assert!(
        between.contains("check_abort!(abort_rx);"),
        "发 sidecar 请求前必须再查一次 abort_rx"
    );
}

/// 正式环境终结帧转发后限时等 EOF（不再只限 E2E），超时退出读循环、注销流槽。
#[test]
fn stream_bounds_wait_for_eof_after_terminal_frame() {
    let source = include_str!("stream.rs");
    assert!(source.contains("get_or_insert_with(terminal_eof_deadline)"));
    assert!(source.contains("if deadline_snapshot.is_some()"));
    assert!(source.contains("liveness.note_frame()"));
    assert!(source.contains("liveness.note_terminal()"));
}

#[test]
fn thread_busy_error_keeps_code_and_message_shape() {
    let view = crate::state::ActiveStreamView {
        thread_id: THREAD.to_string(),
        stream_id: "stream-old".to_string(),
        assistant_turn_id: "turn".to_string(),
        status: ActiveStreamStatus::Streaming,
    };
    let error = thread_busy_error(&view).to_string();
    assert!(error.contains(agent_codes::THREAD_STREAM_ACTIVE));
    assert!(error.contains("thread thread-reclaim already has active stream stream-old"));
}
