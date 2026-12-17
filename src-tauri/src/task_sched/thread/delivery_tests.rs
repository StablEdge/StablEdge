//! 投递：窗口归属、认领租约（只认领一次、认领发 claimed 事件、过期回收不重跑）、
//! 原对话已删、`new_thread` 认领时建对话、晚到补标延迟。结算与开跑见 `transition_tests.rs`。

use super::*;
use crate::task_sched::thread::codes::THREAD_SCHEDULE_RUN_INTERRUPTED;
use crate::task_sched::thread::service;
use crate::task_sched::thread::test_support::{create, daily, request, row, setup, utc, THREAD};
use crate::task_sched::thread::tick::tick_once;

const OWNER: &str = "this-process";
const CREATED: &str = "2027-01-04T08:00:00Z";

fn anywhere(_: &str, _: Option<&str>) -> bool {
    true
}

fn nowhere(_: &str, _: Option<&str>) -> bool {
    false
}

/// 登记一条每天 09:00 的定时并跑到点，返回（定时项 id，运行记录 id，到点毫秒）。
fn enqueue(conn: &Connection) -> (String, String, i64) {
    let dto = create(conn, THREAD, daily("09:00"), utc(CREATED));
    enqueue_due(conn, dto.id, dto.next_due_at.expect("next due"))
}

fn enqueue_due(conn: &Connection, schedule_id: String, due: i64) -> (String, String, i64) {
    let changes = tick_once(conn, OWNER, due).expect("tick");
    let run_id = changes.runs[0].run_id.clone();
    (schedule_id, run_id, due)
}

fn run(conn: &Connection, id: &str) -> RunRow {
    store_run::get(conn, id)
        .expect("read run")
        .expect("run exists")
}

fn claim_at(conn: &Connection, run_id: &str, now_ms: i64) -> Applied<ClaimOutcome> {
    claim(conn, run_id, OWNER, &anywhere, now_ms).expect("claim")
}

#[test]
fn pending_lists_queued_runs_only_for_deliverable_windows() {
    let (_dir, conn) = setup();
    let (_, run_id, due) = enqueue(&conn);
    let mine = pending(&conn, &anywhere).unwrap();
    assert_eq!(mine.len(), 1);
    assert_eq!(mine[0].id, run_id);
    assert!(pending(&conn, &nowhere).unwrap().is_empty());
    claim_at(&conn, &run_id, due);
    assert!(
        pending(&conn, &anywhere).unwrap().is_empty(),
        "claimed is no longer pending"
    );
}

#[test]
fn deliverable_is_asked_about_the_source_conversation() {
    let (_dir, conn) = setup();
    enqueue(&conn);
    let only_source = |thread: &str, _: Option<&str>| thread == THREAD;
    assert_eq!(pending(&conn, &only_source).unwrap().len(), 1);
    let elsewhere = |thread: &str, _: Option<&str>| thread != THREAD;
    assert!(pending(&conn, &elsewhere).unwrap().is_empty());
}

#[test]
fn claim_leases_once_and_expired_lease_fails_without_rerun() {
    let (_dir, conn) = setup();
    let (schedule_id, run_id, due) = enqueue(&conn);
    let first = claim_at(&conn, &run_id, due);
    let ClaimOutcome::Claimed { run: dto, created } = first.value else {
        panic!("expected a claim");
    };
    assert_eq!(dto.status, RUN_STATUS_CLAIMED);
    assert_eq!(dto.exec_thread_id.as_deref(), Some(THREAD));
    assert!(created.is_none(), "origin_thread creates nothing");
    assert_eq!(first.changes.runs.len(), 1, "claim announces the run");
    assert_eq!(first.changes.runs[0].run_id, run_id);
    assert_eq!(first.changes.runs[0].status, RUN_STATUS_CLAIMED);
    let leased = run(&conn, &run_id);
    assert_eq!(leased.lease_owner.as_deref(), Some(OWNER));
    assert_eq!(leased.lease_until, Some(lease_until(due)));
    assert_eq!(leased.started_at, Some(due));
    assert_eq!(
        row(&conn, &schedule_id).unwrap().last_run_status.as_deref(),
        Some(RUN_STATUS_CLAIMED)
    );
    assert_eq!(
        claim_at(&conn, &run_id, due).value,
        ClaimOutcome::NotClaimed
    );

    tick_once(&conn, OWNER, due + MS_PER_MINUTE).unwrap();
    assert_eq!(
        run(&conn, &run_id).status,
        RUN_STATUS_CLAIMED,
        "own live lease kept"
    );
    let expired = lease_until(due) + 1;
    let changes = tick_once(&conn, OWNER, expired).unwrap();
    assert!(changes.runs.iter().any(|run| run.run_id == run_id));
    let failed = run(&conn, &run_id);
    assert_eq!(failed.status, RUN_STATUS_FAILED);
    assert_eq!(
        failed.error_code.as_deref(),
        Some(THREAD_SCHEDULE_RUN_INTERRUPTED)
    );
    assert!(failed.unread);
}

#[test]
fn claim_from_a_window_that_does_not_own_the_project_is_refused() {
    let (_dir, conn) = setup();
    let (_, run_id, due) = enqueue(&conn);
    let refused = claim(&conn, &run_id, OWNER, &nowhere, due).unwrap();
    assert_eq!(refused.value, ClaimOutcome::NotClaimed);
    assert!(refused.changes.is_empty());
    assert_eq!(run(&conn, &run_id).status, RUN_STATUS_QUEUED);
    assert_eq!(
        claim_at(&conn, "tsr_missing", due).value,
        ClaimOutcome::NotClaimed
    );
}

#[test]
fn late_claim_marks_the_run_delayed() {
    let (_dir, conn) = setup();
    let (_, run_id, due) = enqueue(&conn);
    assert!(!run(&conn, &run_id).delayed);
    let late = due + (THREAD_SCHEDULE_DELAYED_THRESHOLD_SECONDS + 1) * MS_PER_SECOND;
    claim_at(&conn, &run_id, late);
    assert!(run(&conn, &run_id).delayed);
}

#[test]
fn claim_fails_the_run_when_the_source_conversation_is_gone() {
    let (_dir, conn) = setup();
    let (_, run_id, due) = enqueue(&conn);
    conn.execute("DELETE FROM thread WHERE id = ?1", [THREAD])
        .unwrap();
    assert_eq!(
        pending(&conn, &nowhere).unwrap().len(),
        1,
        "anyone may clean it up"
    );
    let missing = claim_at(&conn, &run_id, due);
    assert_eq!(missing.value, ClaimOutcome::TargetMissing);
    assert_eq!(missing.changes.runs.len(), 1);
    let failed = run(&conn, &run_id);
    assert_eq!(failed.status, RUN_STATUS_FAILED);
    assert_eq!(
        failed.error_code.as_deref(),
        Some(THREAD_SCHEDULE_TARGET_MISSING)
    );
    assert!(failed.unread);
}

#[test]
fn new_thread_target_creates_a_visible_conversation_on_claim() {
    let (_dir, conn) = setup();
    let mut new_thread = request(THREAD, daily("09:00"));
    new_thread.target = TARGET_NEW_THREAD.to_owned();
    let dto = service::create(&conn, &new_thread, utc(CREATED))
        .unwrap()
        .value;
    let (_, run_id, due) = enqueue_due(&conn, dto.id, dto.next_due_at.unwrap());
    assert_eq!(run(&conn, &run_id).exec_thread_id, None);
    let ClaimOutcome::Claimed {
        run: claimed,
        created,
    } = claim_at(&conn, &run_id, due).value
    else {
        panic!("expected a claim");
    };
    let created = created.expect("a conversation is created");
    assert_eq!(
        claimed.exec_thread_id.as_deref(),
        Some(created.thread_id.as_str())
    );
    assert_eq!(created.from_thread_id, THREAD);
    assert!(created.title.starts_with(&new_thread.title));
    let presence = thread_presence(&conn, &created.thread_id).unwrap();
    assert!(presence.is_some_and(|presence| !presence.hidden));
}
