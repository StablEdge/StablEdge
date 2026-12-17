//! 结算状态机：幂等与同步「上次运行」、硬例外、cancelled 不计未读（含宿主按用户停止兜底改记）、
//! released 放回 queued（`new_thread` 接着用已建的对话）、非法转移与入参校验。
//! 开跑与租约过期回收见 `run_start_tests.rs`。

use super::*;
use crate::storage::db::turn_interrupt::InterruptRecord;
use crate::task_sched::thread::constants::MS_PER_MINUTE;
use crate::task_sched::thread::delivery::{pending, ClaimOutcome};
use crate::task_sched::thread::dto::run_dto;
use crate::task_sched::thread::run_start::start;
use crate::task_sched::thread::service;
use crate::task_sched::thread::test_support::{
    anywhere, claim_now as claim_at, daily, enqueue_daily as enqueue, enqueue_due, request, row,
    run_row as run, setup, start_running as running, utc, CREATED_AT, LEASE_OWNER as OWNER,
    OTHER_LEASE_OWNER as OTHER_OWNER, THREAD,
};
use crate::task_sched::thread::vocab::TARGET_NEW_THREAD;

const ERROR_CODE: &str = "AGENT_STREAM_FAILED";
const TURN: &str = "turn-1";

fn settlement(outcome: RunOutcome) -> Settlement<'static> {
    Settlement {
        outcome,
        error_code: None,
        attention_reason: None,
        summary: None,
    }
}

fn failed() -> Settlement<'static> {
    Settlement {
        error_code: Some(ERROR_CODE),
        ..settlement(RunOutcome::Failed)
    }
}

fn settle_as(
    conn: &Connection,
    run_id: &str,
    settlement: &Settlement<'_>,
    now_ms: i64,
) -> Applied<()> {
    settle(conn, run_id, settlement, OWNER, now_ms).expect("settle")
}

fn rejected(conn: &Connection, run_id: &str, outcome: RunOutcome) -> &'static str {
    settle(conn, run_id, &settlement(outcome), OWNER, 0)
        .expect_err("rejected")
        .code
}

#[test]
fn settle_is_idempotent_and_syncs_the_last_run() {
    let (_dir, conn) = setup();
    let (schedule_id, run_id, due) = enqueue(&conn);
    running(&conn, &run_id, due);
    let long = "汇".repeat(THREAD_SCHEDULE_RUN_SUMMARY_MAX_CHARS + 5);
    let done = Settlement {
        summary: Some(&long),
        ..settlement(RunOutcome::Succeeded)
    };
    let applied = settle_as(&conn, &run_id, &done, due + MS_PER_MINUTE);
    assert_eq!(applied.changes.runs.len(), 1);
    assert_eq!(applied.changes.schedules.len(), 1);
    let settled = run(&conn, &run_id);
    assert_eq!(settled.status, RUN_STATUS_SUCCEEDED);
    assert_eq!(settled.finished_at, Some(due + MS_PER_MINUTE));
    assert!(settled.unread);
    assert_eq!(settled.lease_owner, None);
    assert_eq!(
        settled.summary.map(|text| text.chars().count()),
        Some(THREAD_SCHEDULE_RUN_SUMMARY_MAX_CHARS)
    );
    assert_eq!(
        row(&conn, &schedule_id).unwrap().last_run_status.as_deref(),
        Some(RUN_STATUS_SUCCEEDED)
    );
    let again = settle_as(&conn, &run_id, &failed(), due);
    assert!(again.changes.is_empty(), "terminal runs are not rewritten");
    assert_eq!(run(&conn, &run_id).status, RUN_STATUS_SUCCEEDED);
    let unknown = settle_as(&conn, "tsr_missing", &done, due);
    assert!(unknown.changes.is_empty());
}

#[test]
fn settle_records_blocked_kinds_and_cancelled_runs_are_read() {
    let (_dir, conn) = setup();
    let (schedule_id, run_id, due) = enqueue(&conn);
    running(&conn, &run_id, due);
    let kinds = vec!["knowledge_write".to_owned(), "memory_write".to_owned()];
    let blocked = Settlement {
        attention_reason: Some(&kinds),
        ..settlement(RunOutcome::NeedsAttention)
    };
    settle_as(&conn, &run_id, &blocked, due);
    let attention = run(&conn, &run_id);
    assert_eq!(attention.status, RUN_STATUS_NEEDS_ATTENTION);
    assert_eq!(run_dto(&attention).attention_reason, kinds);

    let next = row(&conn, &schedule_id).unwrap().next_due_at.unwrap();
    let (_, second, _) = enqueue_due(&conn, schedule_id, next);
    claim_at(&conn, &second, next);
    settle_as(&conn, &second, &settlement(RunOutcome::Cancelled), next);
    let stopped = run(&conn, &second);
    assert_eq!(stopped.status, RUN_STATUS_CANCELLED);
    assert!(!stopped.unread, "the user stopped it");
}

#[test]
fn released_claim_goes_back_to_queued_and_can_be_claimed_again() {
    let (_dir, conn) = setup();
    let (schedule_id, run_id, due) = enqueue(&conn);
    claim_at(&conn, &run_id, due);
    let release = settlement(RunOutcome::Released);
    let foreign = settle(&conn, &run_id, &release, OTHER_OWNER, due);
    assert_eq!(foreign.unwrap_err().code, THREAD_SCHEDULE_RUN_NOT_CLAIMED);

    let released = settle_as(&conn, &run_id, &release, due);
    assert_eq!(released.changes.runs.len(), 1);
    assert_eq!(released.changes.runs[0].status, RUN_STATUS_QUEUED);
    let queued = run(&conn, &run_id);
    assert_eq!(queued.status, RUN_STATUS_QUEUED);
    assert_eq!((queued.lease_owner, queued.lease_until), (None, None));
    assert_eq!(queued.started_at, None);
    assert_eq!(
        row(&conn, &schedule_id).unwrap().last_run_status.as_deref(),
        Some(RUN_STATUS_QUEUED)
    );
    assert_eq!(pending(&conn, &anywhere).unwrap().len(), 1);
    let twice = settle_as(&conn, &run_id, &release, due);
    assert!(twice.changes.is_empty(), "no-op on queued");

    let again = claim_at(&conn, &run_id, due);
    assert!(matches!(again, ClaimOutcome::Claimed { .. }));
    assert_eq!(run(&conn, &run_id).status, RUN_STATUS_CLAIMED);
}

#[test]
fn released_new_thread_run_reuses_its_conversation() {
    let (_dir, conn) = setup();
    let mut new_thread = request(THREAD, daily("09:00"));
    new_thread.target = TARGET_NEW_THREAD.to_owned();
    let dto = service::create(&conn, &new_thread, utc(CREATED_AT))
        .unwrap()
        .value;
    let (_, run_id, due) = enqueue_due(&conn, dto.id, dto.next_due_at.unwrap());
    let ClaimOutcome::Claimed { created, .. } = claim_at(&conn, &run_id, due) else {
        panic!("expected a claim");
    };
    let first = created.expect("a conversation is created").thread_id;
    settle_as(&conn, &run_id, &settlement(RunOutcome::Released), due);
    assert_eq!(run(&conn, &run_id).exec_thread_id, Some(first.clone()));
    let ClaimOutcome::Claimed { run, created } = claim_at(&conn, &run_id, due) else {
        panic!("expected a second claim");
    };
    assert!(created.is_none(), "no second conversation");
    assert_eq!(run.exec_thread_id, Some(first));
}

#[test]
fn illegal_transitions_are_rejected() {
    let (_dir, conn) = setup();
    let (_, run_id, due) = enqueue(&conn);
    let queued = settle(&conn, &run_id, &failed(), OWNER, due);
    assert_eq!(queued.unwrap_err().code, THREAD_SCHEDULE_RUN_NOT_CLAIMED);
    let premature = rejected(&conn, &run_id, RunOutcome::Succeeded);
    assert_eq!(premature, THREAD_SCHEDULE_RUN_NOT_CLAIMED);

    claim_at(&conn, &run_id, due);
    let unsent = rejected(&conn, &run_id, RunOutcome::Succeeded);
    assert_eq!(unsent, THREAD_SCHEDULE_RUN_TRANSITION_INVALID);
    let kinds = ["knowledge_write".to_owned()];
    let blocked = Settlement {
        attention_reason: Some(&kinds[..]),
        ..settlement(RunOutcome::NeedsAttention)
    };
    let error = settle(&conn, &run_id, &blocked, OWNER, due).unwrap_err();
    assert_eq!(error.code, THREAD_SCHEDULE_RUN_TRANSITION_INVALID);
    assert_eq!(run(&conn, &run_id).status, RUN_STATUS_CLAIMED);

    assert!(start(&conn, &run_id, THREAD, OWNER, due).unwrap().value);
    assert_eq!(
        rejected(&conn, &run_id, RunOutcome::Released),
        THREAD_SCHEDULE_RUN_TRANSITION_INVALID
    );
    assert_eq!(run(&conn, &run_id).status, RUN_STATUS_RUNNING);
}

#[test]
fn settle_arguments_are_checked() {
    let (_dir, conn) = setup();
    let (_, run_id, due) = enqueue(&conn);
    running(&conn, &run_id, due);
    let no_code = rejected(&conn, &run_id, RunOutcome::Failed);
    assert_eq!(no_code, SCHEDULE_ARGUMENT_INVALID);
    let blank = [" ".to_owned()];
    for kinds in [None, Some(&[][..]), Some(&blank[..])] {
        let blocked = Settlement {
            attention_reason: kinds,
            ..settlement(RunOutcome::NeedsAttention)
        };
        let error = settle(&conn, &run_id, &blocked, OWNER, due).unwrap_err();
        assert_eq!(error.code, SCHEDULE_ARGUMENT_INVALID);
    }
    assert_eq!(run(&conn, &run_id).status, RUN_STATUS_RUNNING);
    settle_as(&conn, &run_id, &failed(), due);
    let failed = run(&conn, &run_id);
    assert_eq!(failed.status, RUN_STATUS_FAILED);
    assert_eq!(failed.error_code.as_deref(), Some(ERROR_CODE));
}

/// 执行对话这一轮的收尾记录：`at_ms` 时以 `reason` 中断。
fn interrupted(conn: &Connection, reason: &str, at_ms: i64) {
    let record = InterruptRecord {
        at_ms,
        ..InterruptRecord::default()
    };
    turn_interrupt::begin(conn, THREAD, TURN, &record).unwrap();
    let stopped = InterruptRecord {
        reason: reason.to_owned(),
        ..record
    };
    turn_interrupt::mark_interrupted(conn, THREAD, TURN, &stopped).unwrap();
}

#[test]
fn user_stopped_turns_settle_as_cancelled() {
    let (_dir, conn) = setup();
    let (schedule_id, run_id, due) = enqueue(&conn);
    interrupted(&conn, REASON_USER_STOP, due - MS_PER_MINUTE);
    running(&conn, &run_id, due);
    settle_as(&conn, &run_id, &settlement(RunOutcome::Succeeded), due);
    assert_eq!(
        run(&conn, &run_id).status,
        RUN_STATUS_SUCCEEDED,
        "a stop before this turn started does not count"
    );

    let next = row(&conn, &schedule_id).unwrap().next_due_at.unwrap();
    let (_, second, _) = enqueue_due(&conn, schedule_id, next);
    running(&conn, &second, next);
    interrupted(&conn, REASON_USER_INSERT, next + MS_PER_MINUTE);
    let applied = settle_as(&conn, &second, &settlement(RunOutcome::Succeeded), next);
    assert_eq!(applied.changes.runs[0].status, RUN_STATUS_CANCELLED);
    let stopped = run(&conn, &second);
    assert_eq!(stopped.status, RUN_STATUS_CANCELLED);
    assert!(!stopped.unread);
}
