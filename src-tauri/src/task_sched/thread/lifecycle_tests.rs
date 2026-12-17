//! 取消 / 暂停 / 恢复 / 模型删除 / 用户删除：幂等、暂停不入队、恢复从现在算、单次过点恢复记 skipped、
//! 删除连记录一起删但留下运行中的那条。

use super::*;
use crate::task_sched::thread::constants::MS_PER_MINUTE;
use crate::task_sched::thread::inbox::runs_page;
use crate::task_sched::thread::settle::{settle, Settlement};
use crate::task_sched::thread::test_support::{
    create, daily, enqueue_daily, force_next_due, row, run_statuses, setup, start_running, utc,
    LEASE_OWNER, OTHER_THREAD, THREAD,
};
use crate::task_sched::thread::tick::tick_once;
use crate::task_sched::thread::types::RunOutcome;
use crate::task_sched::thread::types::ScheduleWhen;
use crate::task_sched::thread::vocab::{
    RUN_STATUS_CANCELLED, RUN_STATUS_QUEUED, RUN_STATUS_RUNNING, RUN_STATUS_SUCCEEDED,
};

const OWNER: &str = "test-process";
const CREATED: &str = "2027-01-04T08:00:00Z";

#[test]
fn pause_is_idempotent_and_blocks_ticks() {
    let (_dir, conn) = setup();
    let dto = create(&conn, THREAD, daily("09:00"), utc(CREATED));
    let paused = set_paused(&conn, &dto.id, true, utc(CREATED)).unwrap();
    assert_eq!(paused.value.status, SCHEDULE_STATUS_PAUSED);
    assert_eq!(paused.value.next_due_at, None);
    assert!(paused.value.next_runs.is_empty());
    assert_eq!(paused.changes.schedules[0].reason, CHANGE_PAUSED);
    let again = set_paused(&conn, &dto.id, true, utc(CREATED)).unwrap();
    assert!(again.changes.is_empty(), "already paused: no event");
    assert_eq!(again.value.status, SCHEDULE_STATUS_PAUSED);
    let later = utc("2027-01-06T12:00:00Z").timestamp_millis();
    tick_once(&conn, OWNER, later).unwrap();
    assert!(
        run_statuses(&conn, &dto.id).is_empty(),
        "paused items never enqueue"
    );
}

#[test]
fn resume_starts_from_now_without_backfill() {
    let (_dir, conn) = setup();
    let dto = create(&conn, THREAD, daily("09:00"), utc(CREATED));
    set_paused(&conn, &dto.id, true, utc(CREATED)).unwrap();
    let resumed = set_paused(&conn, &dto.id, false, utc("2027-01-07T10:00:00Z")).unwrap();
    assert_eq!(resumed.value.status, SCHEDULE_STATUS_ACTIVE);
    assert_eq!(resumed.changes.schedules[0].reason, CHANGE_RESUMED);
    let slot = utc("2027-01-08T09:00:00Z").timestamp_millis();
    assert_eq!(resumed.value.next_due_at, Some(slot + dto.jitter_ms));
    tick_once(&conn, OWNER, utc("2027-01-07T10:00:30Z").timestamp_millis()).unwrap();
    assert!(
        run_statuses(&conn, &dto.id).is_empty(),
        "missed while paused: no run, no skip"
    );
    let again = set_paused(&conn, &dto.id, false, utc("2027-01-07T10:01:00Z")).unwrap();
    assert!(again.changes.is_empty(), "already active: no event");
}

#[test]
fn resume_once_before_due_keeps_original_time() {
    let (_dir, conn) = setup();
    let now = utc(CREATED);
    let dto = create(&conn, THREAD, ScheduleWhen::InMinutes(60), now);
    set_paused(&conn, &dto.id, true, now).unwrap();
    let resumed = set_paused(&conn, &dto.id, false, utc("2027-01-04T08:30:00Z")).unwrap();
    assert_eq!(resumed.value.next_due_at, dto.next_due_at);
}

#[test]
fn resume_once_after_due_records_skipped_and_deletes() {
    let (_dir, conn) = setup();
    let now = utc(CREATED);
    let dto = create(&conn, THREAD, ScheduleWhen::InMinutes(30), now);
    set_paused(&conn, &dto.id, true, now).unwrap();
    let resumed = set_paused(&conn, &dto.id, false, utc("2027-01-04T10:00:00Z")).unwrap();
    assert_eq!(resumed.value.status, SCHEDULE_STATUS_CANCELLED);
    assert_eq!(resumed.value.id, dto.id);
    assert_eq!(resumed.changes.schedules[0].reason, CHANGE_COMPLETED);
    assert_eq!(resumed.changes.runs.len(), 1);
    assert!(resumed.changes.runs[0].unread);
    assert!(row(&conn, &dto.id).is_none(), "one-off row deleted");
    let due = now.timestamp_millis() + 30 * MS_PER_MINUTE;
    assert_eq!(
        run_statuses(&conn, &dto.id),
        [(RUN_STATUS_SKIPPED.to_owned(), false, due)]
    );
    assert_eq!(
        code(set_paused(&conn, &dto.id, false, now)),
        codes::SCHEDULE_NOT_FOUND
    );
}

fn code<T: std::fmt::Debug>(result: Result<T, ScheduleError>) -> &'static str {
    result.expect_err("should be rejected").code
}

#[test]
fn set_paused_rejects_cancelled_and_missing() {
    let (_dir, conn) = setup();
    let now = utc(CREATED);
    let dto = create(&conn, THREAD, daily("09:00"), now);
    cancel(&conn, &dto.id, now).unwrap();
    assert_eq!(
        code(set_paused(&conn, &dto.id, true, now)),
        codes::SCHEDULE_NOT_FOUND
    );
    assert_eq!(
        code(set_paused(&conn, "ts_none", true, now)),
        codes::SCHEDULE_NOT_FOUND
    );
}

#[test]
fn cancel_is_idempotent_and_cancels_queued_runs() {
    let (_dir, conn) = setup();
    let now = utc(CREATED);
    let dto = create(&conn, THREAD, daily("09:00"), now);
    force_next_due(&conn, &dto.id, now.timestamp_millis());
    tick_once(&conn, OWNER, now.timestamp_millis()).unwrap();
    assert_eq!(run_statuses(&conn, &dto.id)[0].0, RUN_STATUS_QUEUED);
    let first = cancel(&conn, &dto.id, now).unwrap();
    assert_eq!(first.changes.schedules[0].reason, CHANGE_CANCELLED);
    assert_eq!(first.changes.runs[0].status, RUN_STATUS_CANCELLED);
    assert_eq!(run_statuses(&conn, &dto.id)[0].0, RUN_STATUS_CANCELLED);
    let stored = row(&conn, &dto.id).expect("cancelled rows are kept");
    assert_eq!(
        (stored.status.as_str(), stored.next_due_at),
        (SCHEDULE_STATUS_CANCELLED, None)
    );
    assert!(cancel(&conn, &dto.id, now).unwrap().changes.is_empty());
    assert!(cancel(&conn, "ts_none", now).unwrap().changes.is_empty());
}

#[test]
fn agent_delete_only_touches_own_thread() {
    let (_dir, conn) = setup();
    let now = utc(CREATED);
    let dto = create(&conn, THREAD, daily("09:00"), now);
    assert_eq!(
        code(delete_own(&conn, OTHER_THREAD, &dto.id, now)),
        codes::SCHEDULE_NOT_FOUND
    );
    assert_eq!(
        code(delete_own(&conn, THREAD, "ts_none", now)),
        codes::SCHEDULE_NOT_FOUND
    );
    assert!(delete_own(&conn, THREAD, &dto.id, now).unwrap().value);
    assert!(!delete_own(&conn, THREAD, &dto.id, now).unwrap().value);
    assert!(row(&conn, &dto.id).is_some(), "agent delete only cancels");
}

#[test]
fn delete_removes_schedule_and_its_runs_idempotently() {
    let (_dir, conn) = setup();
    let now = utc(CREATED);
    let dto = create(&conn, THREAD, daily("09:00"), now);
    force_next_due(&conn, &dto.id, now.timestamp_millis());
    tick_once(&conn, OWNER, now.timestamp_millis()).unwrap();
    cancel(&conn, &dto.id, now).unwrap();
    assert_eq!(run_statuses(&conn, &dto.id)[0].0, RUN_STATUS_CANCELLED);
    let deleted = delete(&conn, &dto.id).unwrap();
    assert_eq!(deleted.changes.schedules[0].reason, CHANGE_DELETED);
    assert_eq!(deleted.changes.schedules[0].schedule_id, dto.id);
    assert!(row(&conn, &dto.id).is_none());
    assert!(run_statuses(&conn, &dto.id).is_empty());
    assert!(delete(&conn, &dto.id).unwrap().changes.is_empty());
    assert!(delete(&conn, "ts_none").unwrap().changes.is_empty());
}

#[test]
fn delete_live_schedule_keeps_the_running_run() {
    let (_dir, conn) = setup();
    let (schedule_id, run_id, due) = enqueue_daily(&conn);
    start_running(&conn, &run_id, due);
    let deleted = delete(&conn, &schedule_id).unwrap();
    assert_eq!(deleted.changes.schedules[0].reason, CHANGE_DELETED);
    assert!(row(&conn, &schedule_id).is_none());
    assert_eq!(
        run_statuses(&conn, &schedule_id),
        [(RUN_STATUS_RUNNING.to_owned(), false, due)]
    );

    // 定时项已经没了，那条运行照常结算，并照常出现在收件箱里（快照列显示标题）。
    let done = Settlement {
        outcome: RunOutcome::Succeeded,
        error_code: None,
        attention_reason: None,
        summary: Some("done"),
    };
    let settled = settle(&conn, &run_id, &done, LEASE_OWNER, due + MS_PER_MINUTE).unwrap();
    assert_eq!(settled.changes.runs.len(), 1);
    assert!(
        settled.changes.schedules.is_empty(),
        "no schedule left to sync"
    );
    let page = runs_page(&conn, false, 20, None).unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].id, run_id);
    assert_eq!(page.items[0].status, RUN_STATUS_SUCCEEDED);
    assert!(page.items[0].unread);
    assert!(!page.items[0].title_snapshot.is_empty());
    assert_eq!(page.unread_total, 1);
}
