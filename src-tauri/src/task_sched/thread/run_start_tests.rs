//! 开跑：带 `schedule_run_id` 的发送核对认领（状态、租约持有者、执行对话），claimed → running
//! 重新计租约并广播；running 的租约过期或持有进程已不在时由 tick 记 failed，不重跑。

use super::*;
use crate::task_sched::thread::codes::THREAD_SCHEDULE_RUN_INTERRUPTED;
use crate::task_sched::thread::constants::MS_PER_MINUTE;
use crate::task_sched::thread::delivery::{lease_until, pending};
use crate::task_sched::thread::settle::{settle, Settlement};
use crate::task_sched::thread::test_support::{
    anywhere, claim_now, enqueue_daily, enqueue_due, row, run_row, setup, start_running,
    LEASE_OWNER, OTHER_LEASE_OWNER, OTHER_THREAD, THREAD,
};
use crate::task_sched::thread::tick::tick_once;
use crate::task_sched::thread::types::RunOutcome;
use crate::task_sched::thread::vocab::{PROFILE_READ_ONLY, RUN_STATUS_FAILED};

#[test]
fn scheduled_turn_start_is_linked_to_the_claim() {
    let (_dir, conn) = setup();
    let (schedule_id, run_id, due) = enqueue_daily(&conn);
    let claimed_by = |thread: &str, owner: &str| authorize(&conn, &run_id, thread, owner).is_ok();
    assert!(!claimed_by(THREAD, LEASE_OWNER), "queued is not claimed");
    claim_now(&conn, &run_id, due);
    assert!(!claimed_by(OTHER_THREAD, LEASE_OWNER), "another thread");
    assert!(!claimed_by(THREAD, OTHER_LEASE_OWNER), "another process");
    let error = authorize(&conn, &run_id, OTHER_THREAD, LEASE_OWNER).unwrap_err();
    assert_eq!(error.code, THREAD_SCHEDULE_RUN_NOT_CLAIMED);
    let profile = authorize(&conn, &run_id, THREAD, LEASE_OWNER).unwrap();
    assert_eq!(profile, PROFILE_READ_ONLY);

    let wrong = start(&conn, &run_id, OTHER_THREAD, LEASE_OWNER, due).unwrap();
    assert!(!wrong.value && wrong.changes.is_empty());
    let started_at = due + MS_PER_MINUTE;
    let started = start(&conn, &run_id, THREAD, LEASE_OWNER, started_at).unwrap();
    assert!(started.value);
    assert_eq!(started.changes.runs.len(), 1);
    assert_eq!(started.changes.runs[0].status, RUN_STATUS_RUNNING);
    let live = run_row(&conn, &run_id);
    assert_eq!(live.status, RUN_STATUS_RUNNING);
    assert_eq!(live.started_at, Some(started_at));
    assert_eq!(live.lease_until, Some(lease_until(started_at)));
    assert_eq!(
        row(&conn, &schedule_id).unwrap().last_run_status.as_deref(),
        Some(RUN_STATUS_RUNNING)
    );
    let repeated = start(&conn, &run_id, THREAD, LEASE_OWNER, started_at).unwrap();
    assert!(!repeated.value);
    assert!(!claimed_by(THREAD, LEASE_OWNER), "running is not claimed");
}

#[test]
fn expired_or_orphaned_running_leases_fail_without_rerun() {
    let (_dir, conn) = setup();
    let (schedule_id, run_id, due) = enqueue_daily(&conn);
    start_running(&conn, &run_id, due);
    tick_once(&conn, LEASE_OWNER, due + MS_PER_MINUTE).unwrap();
    let live = run_row(&conn, &run_id);
    assert_eq!(live.status, RUN_STATUS_RUNNING, "own live lease kept");
    let changes = tick_once(&conn, LEASE_OWNER, lease_until(due) + 1).unwrap();
    assert!(changes.runs.iter().any(|run| run.run_id == run_id));
    let expired = run_row(&conn, &run_id);
    assert_eq!(expired.status, RUN_STATUS_FAILED);
    let code = expired.error_code.as_deref();
    assert_eq!(code, Some(THREAD_SCHEDULE_RUN_INTERRUPTED));
    assert!(expired.unread);
    let done = Settlement {
        outcome: RunOutcome::Succeeded,
        error_code: None,
        attention_reason: None,
        summary: None,
    };
    let late = settle(&conn, &run_id, &done, LEASE_OWNER, due).unwrap();
    assert!(late.changes.is_empty(), "a late settle does not revive it");

    let next = row(&conn, &schedule_id).unwrap().next_due_at.unwrap();
    let (_, second, _) = enqueue_due(&conn, schedule_id, next);
    start_running(&conn, &second, next);
    tick_once(&conn, OTHER_LEASE_OWNER, next + MS_PER_MINUTE).unwrap();
    let orphan = run_row(&conn, &second);
    assert_eq!(orphan.status, RUN_STATUS_FAILED, "left by a dead process");
    let queued = pending(&conn, &anywhere).unwrap();
    assert!(queued.is_empty(), "never re-queued");
}
