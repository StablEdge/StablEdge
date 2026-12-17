//! 结算：`thread_schedule_settle` 的状态机（经 [`super::delivery`] 转出）。
//!
//! 合法转移（其余报 `THREAD_SCHEDULE_RUN_TRANSITION_INVALID`，表同 `docs/error-codes.md` §9.12）：
//!
//! | 当前 | 允许的结局 |
//! |---|---|
//! | claimed（认领了、还没发出） | failed / cancelled / released（→ queued） |
//! | running（这一轮已发出） | succeeded / needs_attention / failed / cancelled |
//! | queued | 只有 released 是空操作；其余报 `THREAD_SCHEDULE_RUN_NOT_CLAIMED` |
//! | 终态 / 不存在 | 一律空操作（幂等，迟到的重复结算） |
//!
//! - 入参：failed 必须带 `error_code`，needs_attention 必须带非空 `attention_reason`，否则
//!   `SCHEDULE_ARGUMENT_INVALID`。
//! - 用户停止：running 报 succeeded，但执行对话这一轮在开跑之后以 `user_stop` / `user_insert`
//!   中断收尾的（`thread_turn_interrupt`），宿主改记 cancelled（不计未读）。
//! - released 只放回本进程持有的认领（`owner`）；租约已被回收（运行已不在 claimed）时报
//!   `THREAD_SCHEDULE_RUN_NOT_CLAIMED`，前端据此丢掉本地认领。

use rusqlite::Connection;

use super::codes::{
    SCHEDULE_ARGUMENT_INVALID, SCHEDULE_STORE_FAILED, THREAD_SCHEDULE_RUN_NOT_CLAIMED,
    THREAD_SCHEDULE_RUN_TRANSITION_INVALID,
};
use super::constants::THREAD_SCHEDULE_RUN_SUMMARY_MAX_CHARS;
use super::delivery::{immediate, sync_schedule};
use super::dto::run_changed;
use super::events::{Applied, Changes};
use super::store_lease::{self, Settled};
use super::store_run::{self, RunRow};
use super::types::{RunOutcome, ScheduleError};
use super::vocab::{
    RUN_STATUS_CANCELLED, RUN_STATUS_CLAIMED, RUN_STATUS_FAILED, RUN_STATUS_NEEDS_ATTENTION,
    RUN_STATUS_QUEUED, RUN_STATUS_RUNNING, RUN_STATUS_SUCCEEDED,
};
use crate::commands::agent::interrupt::{REASON_USER_INSERT, REASON_USER_STOP};
use crate::storage::db::turn_interrupt;

/// 一次结算的入参（命令原样转来）。
#[derive(Debug, Clone, Copy)]
pub(crate) struct Settlement<'a> {
    pub outcome: RunOutcome,
    pub error_code: Option<&'a str>,
    pub attention_reason: Option<&'a [String]>,
    pub summary: Option<&'a str>,
}

/// 结局对应的运行状态：前四个是同名终态，`Released` 回到 queued。
fn target_status(outcome: RunOutcome) -> &'static str {
    match outcome {
        RunOutcome::Succeeded => RUN_STATUS_SUCCEEDED,
        RunOutcome::Failed => RUN_STATUS_FAILED,
        RunOutcome::NeedsAttention => RUN_STATUS_NEEDS_ATTENTION,
        RunOutcome::Cancelled => RUN_STATUS_CANCELLED,
        RunOutcome::Released => RUN_STATUS_QUEUED,
    }
}

fn allowed(status: &str, outcome: RunOutcome) -> bool {
    match outcome {
        RunOutcome::Succeeded | RunOutcome::NeedsAttention => status == RUN_STATUS_RUNNING,
        RunOutcome::Released => status == RUN_STATUS_CLAIMED,
        RunOutcome::Failed | RunOutcome::Cancelled => {
            status == RUN_STATUS_CLAIMED || status == RUN_STATUS_RUNNING
        }
    }
}

fn trimmed(text: Option<&str>) -> Option<&str> {
    text.map(str::trim).filter(|text| !text.is_empty())
}

/// 截到 [`THREAD_SCHEDULE_RUN_SUMMARY_MAX_CHARS`] 个字符；空白视为没有。
fn bounded_summary(summary: Option<&str>) -> Option<String> {
    Some(
        trimmed(summary)?
            .chars()
            .take(THREAD_SCHEDULE_RUN_SUMMARY_MAX_CHARS)
            .collect(),
    )
}

fn non_empty_kinds<'a>(settlement: &Settlement<'a>) -> Option<&'a [String]> {
    settlement
        .attention_reason
        .filter(|kinds| kinds.iter().any(|kind| !kind.trim().is_empty()))
}

fn check_arguments(settlement: &Settlement<'_>) -> Result<(), ScheduleError> {
    match settlement.outcome {
        RunOutcome::Failed if trimmed(settlement.error_code).is_none() => Err(ScheduleError::new(
            SCHEDULE_ARGUMENT_INVALID,
            "a failed run must carry error_code",
        )),
        RunOutcome::NeedsAttention if non_empty_kinds(settlement).is_none() => {
            Err(ScheduleError::new(
                SCHEDULE_ARGUMENT_INVALID,
                "a needs_attention run must carry a non-empty attention_reason",
            ))
        }
        _ => Ok(()),
    }
}

/// 执行对话这一轮是在开跑之后被用户停掉（停止按钮或插入新消息）收尾的。
fn stopped_by_user(conn: &Connection, run: &RunRow) -> rusqlite::Result<bool> {
    let (Some(thread_id), Some(started_at)) = (run.exec_thread_id.as_deref(), run.started_at)
    else {
        return Ok(false);
    };
    let Some(turn) = turn_interrupt::get(conn, thread_id)? else {
        return Ok(false);
    };
    let reason = turn.record.reason.as_str();
    Ok(!turn.running
        && turn.record.at_ms >= started_at
        && (reason == REASON_USER_STOP || reason == REASON_USER_INSERT))
}

/// 运行的执行对话（命令结算 succeeded 前据此等这一轮的收尾记录落库）。
pub(crate) fn exec_thread_of(
    conn: &Connection,
    run_id: &str,
) -> Result<Option<String>, ScheduleError> {
    Ok(store_run::get(conn, run_id)?.and_then(|run| run.exec_thread_id))
}

/// 运行登记时的定时项名称（宿主定时轮提醒的任务名；投递方没记下时据此补）。空名称为 `None`。
pub(crate) fn title_of(conn: &Connection, run_id: &str) -> Result<Option<String>, ScheduleError> {
    let title = store_run::get(conn, run_id)?.map(|run| run.title_snapshot);
    Ok(title.filter(|title| !title.trim().is_empty()))
}

/// 结算一次运行（规则见模块注释）。`owner` 为本进程的租约持有者，只有 released 用到。
pub(crate) fn settle(
    conn: &Connection,
    run_id: &str,
    settlement: &Settlement<'_>,
    owner: &str,
    now_ms: i64,
) -> Result<Applied<()>, ScheduleError> {
    check_arguments(settlement)?;
    let tx = immediate(conn)?;
    let Some(run) = store_run::get(&tx, run_id)? else {
        return Ok(Applied::quiet(()));
    };
    if run.status == RUN_STATUS_QUEUED {
        if settlement.outcome == RunOutcome::Released {
            return Ok(Applied::quiet(()));
        }
        return Err(ScheduleError::new(
            THREAD_SCHEDULE_RUN_NOT_CLAIMED,
            format!("run {run_id} is queued; claim it before settling"),
        ));
    }
    if run.status != RUN_STATUS_CLAIMED && run.status != RUN_STATUS_RUNNING {
        return Ok(Applied::quiet(()));
    }
    if !allowed(&run.status, settlement.outcome) {
        return Err(ScheduleError::new(
            THREAD_SCHEDULE_RUN_TRANSITION_INVALID,
            format!(
                "run {run_id} is {}; it cannot be settled as {:?}",
                run.status, settlement.outcome
            ),
        ));
    }
    let mut changes = Changes::default();
    if settlement.outcome == RunOutcome::Released {
        if !store_lease::release(&tx, run_id, owner)? {
            return Err(ScheduleError::new(
                THREAD_SCHEDULE_RUN_NOT_CLAIMED,
                format!("run {run_id} is not claimed by this process"),
            ));
        }
        record_change(&tx, run_id, RUN_STATUS_QUEUED, &mut changes)?;
        tx.commit()?;
        return Ok(Applied { value: (), changes });
    }
    let outcome = if settlement.outcome == RunOutcome::Succeeded && stopped_by_user(&tx, &run)? {
        RunOutcome::Cancelled
    } else {
        settlement.outcome
    };
    let status = target_status(outcome);
    if !write_terminal(&tx, run_id, settlement, outcome, status, now_ms)? {
        return Ok(Applied::quiet(()));
    }
    record_change(&tx, run_id, status, &mut changes)?;
    tx.commit()?;
    Ok(Applied { value: (), changes })
}

fn write_terminal(
    conn: &Connection,
    run_id: &str,
    settlement: &Settlement<'_>,
    outcome: RunOutcome,
    status: &str,
    now_ms: i64,
) -> Result<bool, ScheduleError> {
    let attention = non_empty_kinds(settlement)
        .map(serde_json::to_string)
        .transpose()
        .map_err(|error| ScheduleError::new(SCHEDULE_STORE_FAILED, error.to_string()))?;
    let summary = bounded_summary(settlement.summary);
    let settled = Settled {
        status,
        error_code: trimmed(settlement.error_code),
        attention_reason: attention.as_deref(),
        summary: summary.as_deref(),
        unread: outcome != RunOutcome::Cancelled,
        finished_at: now_ms,
    };
    Ok(store_lease::settle(conn, run_id, &settled)?)
}

/// 同步定时项的「上次运行」并攒下运行变更事件。
fn record_change(
    conn: &Connection,
    run_id: &str,
    status: &str,
    changes: &mut Changes,
) -> rusqlite::Result<()> {
    if let Some(run) = store_run::get(conn, run_id)? {
        sync_schedule(conn, &run, status, changes)?;
        changes.runs.push(run_changed(&run));
    }
    Ok(())
}

#[cfg(test)]
#[path = "transition_tests.rs"]
mod tests;
