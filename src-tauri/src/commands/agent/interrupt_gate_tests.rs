use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use tempfile::tempdir;

use super::*;
use crate::commands::agent::interrupt::tests::{insert_thread, stored};
use crate::commands::agent::interrupt::{note_stop_reason, StopReason, REASON_USER_INSERT};
use crate::state::{
    next_stream_session_id, ActiveStreamStatus, RegisterStreamResult, StreamAbortSlot,
    StreamRegistry,
};

/// 另一连接持写锁的时长：收尾写库因此卡在 busy 等待里，模拟"写库很慢"。
/// 远小于 `busy_timeout`，写入最终仍会落库。
const HOLD_LOCK_FOR: Duration = Duration::from_millis(500);
const THREAD: &str = "t-gate";
/// 停止原因表是进程级的，按 stream_id 取；用独有的 id 避免与并行的其他测试串号。
const FIRST: &str = "gate-stream-1";
const SECOND: &str = "gate-stream-2";

fn hold_write_lock(root: &Path) -> std::thread::JoinHandle<()> {
    let root = root.to_path_buf();
    let (locked_tx, locked_rx) = std::sync::mpsc::channel();
    let holder = std::thread::spawn(move || {
        let conn = crate::storage::db::open_user_db(&root).unwrap();
        conn.execute_batch("BEGIN IMMEDIATE").unwrap();
        locked_tx.send(()).unwrap();
        std::thread::sleep(HOLD_LOCK_FOR);
        conn.execute_batch("COMMIT").unwrap();
    });
    locked_rx.recv().unwrap();
    holder
}

fn slot(session_id: u64, stream_id: &str) -> StreamAbortSlot {
    let (tx, _) = tokio::sync::watch::channel(false);
    let (_, completion_rx) = tokio::sync::watch::channel(false);
    StreamAbortSlot {
        session_id,
        tx,
        completion_rx,
        generation: 1,
        thread_id: THREAD.to_string(),
        stream_id: stream_id.to_string(),
        assistant_turn_id: stream_id.to_string(),
        status: ActiveStreamStatus::Streaming,
        liveness: Default::default(),
    }
}

/// 收尾写库撞锁变慢时：(a) 流在落库前就已注销，同一对话的新一轮能立刻登记；
/// (b) 新一轮读到的是上一轮的收尾结局（`user_insert`），而不是半截的 `running`
/// （那会被误判成 `app_exit`）——即新一轮的记录读写不早于上一轮收尾落库。
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn slow_finish_write_releases_stream_first_and_next_turn_waits_for_it() {
    let root = tempdir().unwrap();
    insert_thread(root.path(), THREAD);
    let registry = Arc::new(tokio::sync::RwLock::new(StreamRegistry::default()));
    let first_session = next_stream_session_id();
    assert_eq!(
        registry.write().await.register(slot(first_session, FIRST)),
        RegisterStreamResult::Registered
    );
    let (tracker, _) =
        TurnTracker::start_serialized(root.path().to_path_buf(), THREAD, "a1", FIRST, None).await;
    note_stop_reason(FIRST, StopReason::UserInsert);

    let holder = hold_write_lock(root.path());
    let release_registry = registry.clone();
    let release = async move {
        release_registry
            .write()
            .await
            .remove_if_session(THREAD, first_session);
    };
    let (completion_tx, completion_rx) = tokio::sync::watch::channel(false);
    tracker
        .finish_then_release(true, None, release, completion_tx)
        .await;

    // (a) 写库还卡在锁上，流已注销，新一轮登记成功。
    assert!(!*completion_rx.borrow(), "收尾写库应仍在等锁");
    assert_eq!(
        registry
            .write()
            .await
            .register(slot(next_stream_session_id(), SECOND)),
        RegisterStreamResult::Registered
    );

    // (b) 新一轮读记录要等上一轮落库，读到的是插入消息这一结局；若先于落库读到
    // `running` 行，这里会是 `app_exit`。
    let (_, delivery) =
        TurnTracker::start_serialized(root.path().to_path_buf(), THREAD, "a2", SECOND, Some("a1"))
            .await;
    assert!(*completion_rx.borrow(), "新一轮读记录前上一轮必须已落库");
    let delivered = delivery.expect("上一轮的中断记录应下发");
    assert_eq!(delivered.reason, REASON_USER_INSERT);
    assert_eq!(delivered.prior_interrupts, 0);
    holder.join().unwrap();

    let row = stored(root.path(), THREAD).unwrap();
    assert_eq!(row.assistant_turn_id, "a2");
    assert!(row.running);
}

/// 门禁按对话区分：不同对话互不等待；没人持有后条目会被回收，表不会无界增长。
#[tokio::test]
async fn gates_are_per_thread_and_reclaimed_when_idle() {
    let held = lock_thread("gate-a").await;
    tokio::time::timeout(Duration::from_secs(1), lock_thread("gate-b"))
        .await
        .expect("另一对话不应被阻塞");
    drop(held);
    let _ = gate_for("gate-c");
    let gates = gates().lock().unwrap();
    for idle in ["gate-a", "gate-b"] {
        let live = gates.get(idle).map(Weak::strong_count).unwrap_or_default();
        assert_eq!(live, 0, "{idle} 已无人持有");
    }
}
