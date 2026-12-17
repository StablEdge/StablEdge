use super::*;
use serde_json::json;
use tempfile::tempdir;

pub(crate) fn insert_thread(root: &Path, id: &str) {
    let conn = crate::storage::db::open_user_db(root).unwrap();
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden) \
         VALUES (?1, '', '{}', '1', 1, 0)",
        [id],
    )
    .unwrap();
}

pub(crate) fn stored(root: &Path, id: &str) -> Option<turn_interrupt::StoredTurn> {
    let conn = crate::storage::db::open_user_db(root).unwrap();
    turn_interrupt::get(&conn, id).unwrap()
}

#[test]
fn errors_are_classified_by_code_status_and_text() {
    let reason = |event: Value| classify_error(&event).0;
    assert_eq!(
        reason(json!({"type": "error", "code": "QUOTA_EXHAUSTED", "status": 403})),
        REASON_QUOTA_EXHAUSTED
    );
    assert_eq!(
        reason(json!({"type": "error", "detail": "Recursion limit of 4096 reached"})),
        REASON_STEP_LIMIT
    );
    assert_eq!(
        reason(json!({"type": "error", "code": "PROVIDER_READ_TIMEOUT", "status": 502})),
        REASON_TIMEOUT
    );
    assert_eq!(
        reason(json!({"type": "error", "code": "PROVIDER_UPSTREAM_DISCONNECTED"})),
        REASON_NETWORK
    );
    let (reason, status, _) = classify_error(&json!({
        "type": "error", "status": 502, "upstream_http_status": 529, "detail": "overloaded"
    }));
    assert_eq!((reason, status), (REASON_UPSTREAM_ERROR, Some(529)));
    assert_eq!(
        classify_error(&json!({"type": "error", "message": "boom"})),
        (REASON_INTERNAL_ERROR, None, "boom".to_string())
    );
}

#[test]
fn a_stopped_tool_call_is_delivered_once_with_the_history_that_ends_on_it() {
    let root = tempdir().unwrap();
    insert_thread(root.path(), "t1");

    let (mut tracker, delivery) = TurnTracker::start(root.path(), "t1", "a1", "s1", None);
    assert_eq!(delivery, None);
    tracker.observe(&json!({"type": "token", "content": "好的"}));
    tracker.observe(&json!({"type": "tool_start", "tool": "terminal", "call_id": "c1"}));
    assert_eq!(stored(root.path(), "t1").unwrap().record.stage, STAGE_TOOL);
    note_stop_reason("s1", StopReason::UserStop);
    tracker.finish(true, None);

    let row = stored(root.path(), "t1").unwrap();
    assert!(!row.running);
    assert_eq!(row.record.reason, REASON_USER_STOP);
    assert_eq!(row.record.tools, vec!["terminal".to_string()]);
    assert!(row.record.partial_output);

    // 重新生成：历史不以 a1 结尾，记录不下发，连续计数归零。
    let (tracker, delivery) = TurnTracker::start(root.path(), "t1", "a2", "s2", Some("a0"));
    assert_eq!(delivery, None);
    tracker.finish(true, None);
    assert_eq!(
        stored(root.path(), "t1").unwrap().record.prior_interrupts,
        0
    );

    // 接着发：历史以 a2 结尾，下发一次；本轮正常结束后行被删掉。
    let (mut tracker, delivery) = TurnTracker::start(root.path(), "t1", "a3", "s3", Some("a2"));
    assert_eq!(delivery.unwrap().reason, REASON_APP_EXIT);
    tracker.observe(&json!({"type": "done"}));
    tracker.finish(false, None);
    assert_eq!(stored(root.path(), "t1"), None);
}

#[test]
fn a_workflow_node_timeout_is_recorded_as_task_timeout_not_user_stop() {
    use crate::commands::agent::stop_reason::{REASON_TASK_CANCEL, REASON_TASK_TIMEOUT};
    let root = tempdir().unwrap();
    insert_thread(root.path(), "task-run-node");

    let (mut tracker, _) = TurnTracker::start(root.path(), "task-run-node", "a1", "task-s1", None);
    tracker.observe(&json!({"type": "token", "content": "partial"}));
    note_stop_reason("task-s1", StopReason::TaskTimeout);
    tracker.observe(&json!({"type": "done", "reason": "aborted"}));
    tracker.finish(false, None);
    let row = stored(root.path(), "task-run-node").unwrap();
    assert_eq!(row.record.reason, REASON_TASK_TIMEOUT);
    assert_ne!(row.record.reason, REASON_USER_STOP);

    let (tracker, _) = TurnTracker::start(root.path(), "task-run-node", "a2", "task-s2", None);
    note_stop_reason("task-s2", StopReason::TaskCancel);
    tracker.finish(true, None);
    let row = stored(root.path(), "task-run-node").unwrap();
    assert_eq!(row.record.reason, REASON_TASK_CANCEL);
}

#[test]
fn consecutive_interrupts_count_up_and_a_leftover_running_turn_is_an_app_exit() {
    let root = tempdir().unwrap();
    insert_thread(root.path(), "t1");

    let (mut tracker, _) = TurnTracker::start(root.path(), "t1", "a1", "s1", None);
    tracker.observe(&json!({"type": "llm_retry"}));
    tracker.observe(&json!({"type": "error", "status": 502, "upstream_http_status": 529}));
    tracker.finish(false, None);

    let (mut tracker, delivery) = TurnTracker::start(root.path(), "t1", "a2", "s2", Some("a1"));
    let delivered = delivery.unwrap();
    assert_eq!(delivered.reason, REASON_UPSTREAM_ERROR);
    assert_eq!(
        (delivered.upstream_status, delivered.retries),
        (Some(529), 1)
    );
    tracker.observe(&json!({
        "type": "tool_permission_request", "tool_name": "file_write", "approval_id": "p1"
    }));
    // 应用在审批等待中退出：行停在 running，下一次读出时按 app_exit 下发。
    drop(tracker);

    let (_, delivery) = TurnTracker::start(root.path(), "t1", "a3", "s3", Some("a2"));
    let delivered = delivery.unwrap();
    assert_eq!(delivered.reason, REASON_APP_EXIT);
    assert_eq!(delivered.prior_interrupts, 1);
    assert!(delivered.approval_requested);
    assert_eq!(delivered.tools, vec!["file_write".to_string()]);
}

/// 另一连接持写锁的时长：远小于 busy_timeout（写入应等待），又大于下方调短的 busy_timeout。
const HOLD_LOCK_FOR: std::time::Duration = std::time::Duration::from_millis(150);
const SHORT_BUSY_TIMEOUT: std::time::Duration = std::time::Duration::from_millis(20);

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

/// 中断记录写入撞上别的写事务（例如大会话整段保存）：锁释放后照样落库，
/// 即使这次等满了 busy_timeout，也由退避重试补上。
#[test]
fn interrupt_record_lands_after_a_concurrent_writer_releases_the_lock() {
    let root = tempdir().unwrap();
    insert_thread(root.path(), "t1");
    let (mut tracker, _) = TurnTracker::start(root.path(), "t1", "a1", "s1", None);
    tracker
        .conn
        .as_ref()
        .unwrap()
        .busy_timeout(SHORT_BUSY_TIMEOUT)
        .unwrap();
    let holder = hold_write_lock(root.path());
    tracker.note_network_failure("stream_eof");
    tracker.finish(false, None);
    holder.join().unwrap();
    let row = stored(root.path(), "t1").unwrap();
    assert!(!row.running);
    assert_eq!(row.record.reason, REASON_NETWORK);
}

#[test]
fn a_stream_cut_before_the_terminal_frame_is_a_network_interrupt() {
    let root = tempdir().unwrap();
    insert_thread(root.path(), "t1");
    let (mut tracker, _) = TurnTracker::start(root.path(), "t1", "a1", "s1", None);
    tracker.note_network_failure("stream_eof");
    tracker.finish(false, None);
    assert_eq!(
        stored(root.path(), "t1").unwrap().record.reason,
        REASON_NETWORK
    );
}
