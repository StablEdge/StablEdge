//! tick：按时入队、≤7 天补跑一次（delayed）、>7 天记 skipped、单次删行、幂等、中断恢复、
//! 绝对单次重算、保留策略与对话删除级联。

use super::*;
use crate::task_sched::thread::cascade::cascade_thread_deleted;
use crate::task_sched::thread::codes::THREAD_SCHEDULE_RUN_INTERRUPTED;
use crate::task_sched::thread::constants::{MS_PER_MINUTE, THREAD_SCHEDULE_RUN_RETENTION_MAX_ROWS};
use crate::task_sched::thread::lifecycle::cancel;
use crate::task_sched::thread::store_run::RunRow;
use crate::task_sched::thread::test_support::{
    create, daily, row, run_statuses, setup, utc, THREAD,
};
use crate::task_sched::thread::trigger::new_run;
use crate::task_sched::thread::types::ScheduleWhen;
use crate::task_sched::thread::vocab::{
    CHANGE_COMPLETED, RUN_STATUS_CANCELLED, RUN_STATUS_CLAIMED, RUN_STATUS_QUEUED,
    RUN_STATUS_SKIPPED, RUN_STATUS_SUCCEEDED,
};

const OWNER: &str = "this-process";
const CREATED: &str = "2027-01-04T08:00:00Z";

fn ms(text: &str) -> i64 {
    utc(text).timestamp_millis()
}

#[test]
fn due_daily_enqueues_once_and_advances() {
    let (_dir, conn) = setup();
    let dto = create(&conn, THREAD, daily("09:00"), utc(CREATED));
    let due = dto.next_due_at.unwrap();
    assert!(
        tick_once(&conn, OWNER, due - 1).unwrap().runs.is_empty(),
        "not yet due"
    );
    let changes = tick_once(&conn, OWNER, due).unwrap();
    assert_eq!(changes.runs.len(), 1);
    assert_eq!(changes.runs[0].status, RUN_STATUS_QUEUED);
    assert_eq!(changes.runs[0].exec_thread_id.as_deref(), Some(THREAD));
    assert_eq!(
        run_statuses(&conn, &dto.id),
        [(RUN_STATUS_QUEUED.to_owned(), false, due)]
    );
    let stored = row(&conn, &dto.id).unwrap();
    assert_eq!(stored.run_count, 1);
    assert_eq!(stored.last_run_at, Some(due));
    assert_eq!(
        stored.next_due_at,
        Some(ms("2027-01-05T09:00:00Z") + dto.jitter_ms)
    );
    assert!(
        tick_once(&conn, OWNER, due).unwrap().runs.is_empty(),
        "idempotent"
    );
    assert_eq!(run_statuses(&conn, &dto.id).len(), 1);
}

#[test]
fn missed_within_seven_days_catches_up_once_as_delayed() {
    let (_dir, conn) = setup();
    let dto = create(&conn, THREAD, daily("09:00"), utc(CREATED));
    let now = ms("2027-01-08T12:00:00Z");
    tick_once(&conn, OWNER, now).unwrap();
    let latest = ms("2027-01-08T09:00:00Z") + dto.jitter_ms;
    assert_eq!(
        run_statuses(&conn, &dto.id),
        [(RUN_STATUS_QUEUED.to_owned(), true, latest)]
    );
    let stored = row(&conn, &dto.id).unwrap();
    assert_eq!(
        stored.next_due_at,
        Some(ms("2027-01-09T09:00:00Z") + dto.jitter_ms)
    );
    assert_eq!(stored.run_count, 1);
}

#[test]
fn long_offline_repeat_catches_up_latest_slot_only() {
    let (_dir, conn) = setup();
    let dto = create(&conn, THREAD, daily("09:00"), utc(CREATED));
    let now = ms("2027-01-20T09:30:00Z");
    tick_once(&conn, OWNER, now).unwrap();
    let latest = ms("2027-01-20T09:00:00Z") + dto.jitter_ms;
    assert_eq!(
        run_statuses(&conn, &dto.id),
        [(RUN_STATUS_QUEUED.to_owned(), true, latest)]
    );
}

#[test]
fn once_missed_more_than_seven_days_is_skipped_and_removed() {
    let (_dir, conn) = setup();
    let dto = create(&conn, THREAD, ScheduleWhen::InMinutes(10), utc(CREATED));
    let due = dto.next_due_at.unwrap();
    let changes = tick_once(&conn, OWNER, ms("2027-01-12T08:11:00Z")).unwrap();
    assert_eq!(
        run_statuses(&conn, &dto.id),
        [(RUN_STATUS_SKIPPED.to_owned(), false, due)]
    );
    assert!(row(&conn, &dto.id).is_none());
    assert_eq!(changes.schedules[0].reason, CHANGE_COMPLETED);
}

#[test]
fn once_on_time_runs_and_is_removed() {
    let (_dir, conn) = setup();
    let dto = create(&conn, THREAD, ScheduleWhen::InMinutes(10), utc(CREATED));
    let due = dto.next_due_at.unwrap();
    tick_once(&conn, OWNER, due + MS_PER_MINUTE).unwrap();
    assert_eq!(
        run_statuses(&conn, &dto.id),
        [(RUN_STATUS_QUEUED.to_owned(), false, due)]
    );
    assert!(row(&conn, &dto.id).is_none());
}

#[test]
fn wall_clock_once_is_recomputed_from_timezone_data() {
    let (_dir, conn) = setup();
    let dto = create(
        &conn,
        THREAD,
        ScheduleWhen::At("2027-03-14T02:30".to_owned()),
        utc(CREATED),
    );
    conn.execute(
        "UPDATE thread_schedule SET timezone = 'America/New_York' WHERE id = ?1",
        [&dto.id],
    )
    .unwrap();
    // 库里的派生值按旧时区数据算出（这里是 UTC），tick 前按当前数据重算：NY 空洞顺延到 03:00 EDT。
    let changes = tick_once(&conn, OWNER, ms(CREATED)).unwrap();
    assert_eq!(changes.schedules.len(), 1);
    assert_eq!(
        row(&conn, &dto.id).unwrap().next_due_at,
        Some(ms("2027-03-14T07:00:00Z"))
    );
    assert!(
        tick_once(&conn, OWNER, ms(CREATED)).unwrap().is_empty(),
        "stable after recompute"
    );
}

fn insert_run(
    conn: &rusqlite::Connection,
    schedule_id: &str,
    status: &str,
    at: i64,
    owner: Option<&str>,
) {
    let schedule = row(conn, schedule_id).unwrap();
    let run = RunRow {
        status: status.to_owned(),
        finished_at: Some(at),
        lease_owner: owner.map(str::to_owned),
        ..new_run(&schedule, at, status, false, at)
    };
    assert!(store_run::insert_or_ignore(conn, &run).unwrap());
}

#[test]
fn interrupted_runs_from_previous_process_fail_without_rerun() {
    let (_dir, conn) = setup();
    let dto = create(&conn, THREAD, daily("09:00"), utc(CREATED));
    insert_run(
        &conn,
        &dto.id,
        RUN_STATUS_CLAIMED,
        ms(CREATED),
        Some("old-process"),
    );
    insert_run(
        &conn,
        &dto.id,
        RUN_STATUS_CLAIMED,
        ms(CREATED) + 1,
        Some(OWNER),
    );
    let changes = tick_once(&conn, OWNER, ms(CREATED) + 2).unwrap();
    assert_eq!(changes.runs.len(), 1);
    assert_eq!(changes.runs[0].status, RUN_STATUS_FAILED);
    let error: Option<String> = conn
        .query_row(
            "SELECT error_code FROM thread_schedule_run WHERE due_at = ?1",
            [ms(CREATED)],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(error.as_deref(), Some(THREAD_SCHEDULE_RUN_INTERRUPTED));
    let statuses: Vec<String> = run_statuses(&conn, &dto.id)
        .into_iter()
        .map(|r| r.0)
        .collect();
    assert_eq!(
        statuses,
        [RUN_STATUS_FAILED, RUN_STATUS_CLAIMED],
        "own lease untouched"
    );
}

#[test]
fn retention_keeps_latest_rows_and_drops_old_ones() {
    let (_dir, conn) = setup();
    let dto = create(&conn, THREAD, daily("09:00"), utc(CREATED));
    let now = ms(CREATED);
    let extra = 5;
    for index in 0..THREAD_SCHEDULE_RUN_RETENTION_MAX_ROWS + extra {
        insert_run(&conn, &dto.id, RUN_STATUS_SUCCEEDED, now - 1 - index, None);
    }
    let old = now - 91 * crate::task_sched::thread::constants::MS_PER_DAY;
    insert_run(&conn, &dto.id, RUN_STATUS_SKIPPED, old, None);
    let gone = create(&conn, THREAD, daily("10:00"), utc("2026-09-01T00:00:00Z"));
    cancel(&conn, &gone.id, utc("2026-09-01T00:00:00Z")).unwrap();
    tick_once(&conn, OWNER, now).unwrap();
    let kept = run_statuses(&conn, &dto.id);
    assert_eq!(kept.len() as i64, THREAD_SCHEDULE_RUN_RETENTION_MAX_ROWS);
    assert!(kept
        .iter()
        .all(|(_, _, due)| *due >= now - THREAD_SCHEDULE_RUN_RETENTION_MAX_ROWS));
    assert!(
        row(&conn, &gone.id).is_none(),
        "cancelled for 90+ days is purged"
    );
}

#[test]
fn thread_deletion_drops_schedules_and_detaches_runs() {
    let (_dir, conn) = setup();
    let dto = create(&conn, THREAD, daily("09:00"), utc(CREATED));
    let due = dto.next_due_at.unwrap();
    insert_run(&conn, &dto.id, RUN_STATUS_SUCCEEDED, due - 1, None);
    tick_once(&conn, OWNER, due).unwrap();
    let changes = cascade_thread_deleted(&conn, THREAD, due + 1).unwrap();
    assert_eq!(changes.schedules.len(), 1);
    assert!(row(&conn, &dto.id).is_none());
    let statuses: Vec<String> = run_statuses(&conn, &dto.id)
        .into_iter()
        .map(|r| r.0)
        .collect();
    assert_eq!(statuses, [RUN_STATUS_SUCCEEDED, RUN_STATUS_CANCELLED]);
    let attached: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM thread_schedule_run WHERE exec_thread_id IS NOT NULL",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(attached, 0);
}
