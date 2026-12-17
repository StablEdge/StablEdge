//! 取消、暂停 / 恢复、模型侧删除（即取消）与用户删除。都在一个 IMMEDIATE 事务里读改写，返回要广播的事件。
//!
//! 暂停期间 tick 不入队、不补跑（`next_due_at` 清空）；恢复从「现在」往后推，暂停期间错过的
//! 不补、也不记。单次项恢复时已过原定时刻：记一条未读的 skipped 运行记录并删行，返回删行前的
//! 快照（`status = cancelled`），事件 reason 为 `completed`。

use chrono::{DateTime, Utc};
use rusqlite::{Connection, Transaction, TransactionBehavior};

use super::calendar::next_slot_after;
use super::cascade::delete_settled_for_schedule;
use super::codes;
use super::dto::{run_changed, schedule_changed, schedule_dto};
use super::events::{Applied, Changes};
use super::rule::Rule;
use super::store::{self, ScheduleRow};
use super::store_run;
use super::trigger::new_run;
use super::types::{ScheduleError, ThreadScheduleDto};
use super::tz;
use super::vocab::{
    CHANGE_CANCELLED, CHANGE_COMPLETED, CHANGE_DELETED, CHANGE_PAUSED, CHANGE_RESUMED,
    RUN_STATUS_SKIPPED, SCHEDULE_STATUS_ACTIVE, SCHEDULE_STATUS_CANCELLED, SCHEDULE_STATUS_PAUSED,
};

fn not_found(id: &str) -> ScheduleError {
    ScheduleError::new(
        codes::SCHEDULE_NOT_FOUND,
        format!("schedule {id} not found"),
    )
}

fn begin(conn: &Connection) -> rusqlite::Result<Transaction<'_>> {
    Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
}

/// 取消（改 cancelled、清下次时间，名下还没投递的 queued 记录一并取消）；调用方已开事务。
fn cancel_row(conn: &Connection, row: &ScheduleRow, now_ms: i64) -> rusqlite::Result<Changes> {
    store::set_status(conn, &row.id, SCHEDULE_STATUS_CANCELLED, None, now_ms)?;
    let runs = store_run::cancel_queued_for_schedule(conn, &row.id, now_ms)?;
    Ok(Changes {
        schedules: vec![schedule_changed(row, CHANGE_CANCELLED)],
        runs: runs.iter().map(run_changed).collect(),
    })
}

fn live(row: Option<ScheduleRow>) -> Option<ScheduleRow> {
    row.filter(|row| row.status != SCHEDULE_STATUS_CANCELLED)
}

/// UI 取消（不限所属对话）：已取消 / 不存在都按成功处理。
pub(crate) fn cancel(
    conn: &Connection,
    id: &str,
    now: DateTime<Utc>,
) -> Result<Applied<()>, ScheduleError> {
    let tx = begin(conn)?;
    let Some(row) = live(store::get(&tx, id)?) else {
        return Ok(Applied::quiet(()));
    };
    let changes = cancel_row(&tx, &row, now.timestamp_millis())?;
    tx.commit()?;
    Ok(Applied { value: (), changes })
}

/// UI 删除（不限所属对话、不限状态）：删定时项和它名下的运行记录，对话里的消息不动。
/// 还在 claimed / running 的那条留着等结算，否则结算时找不到记录。不存在按成功处理（幂等）。
/// 模型侧的 `schedule_delete` 仍走 [`delete_own`]（只取消），不让模型清掉用户的运行记录。
pub(crate) fn delete(conn: &Connection, id: &str) -> Result<Applied<()>, ScheduleError> {
    let tx = begin(conn)?;
    let Some(row) = store::get(&tx, id)? else {
        return Ok(Applied::quiet(()));
    };
    store::delete(&tx, &row.id)?;
    delete_settled_for_schedule(&tx, &row.id)?;
    tx.commit()?;
    Ok(Applied {
        value: (),
        changes: Changes {
            schedules: vec![schedule_changed(&row, CHANGE_DELETED)],
            runs: Vec::new(),
        },
    })
}

/// 模型删除：只能删调用对话名下的项（别的对话的项与不存在同样返回 `SCHEDULE_NOT_FOUND`）；
/// 已取消的返回 `deleted = false`。
pub(crate) fn delete_own(
    conn: &Connection,
    from_thread_id: &str,
    id: &str,
    now: DateTime<Utc>,
) -> Result<Applied<bool>, ScheduleError> {
    let tx = begin(conn)?;
    let row = store::get(&tx, id)?
        .filter(|row| row.thread_id == from_thread_id)
        .ok_or_else(|| not_found(id))?;
    if row.status == SCHEDULE_STATUS_CANCELLED {
        return Ok(Applied::quiet(false));
    }
    let changes = cancel_row(&tx, &row, now.timestamp_millis())?;
    tx.commit()?;
    Ok(Applied {
        value: true,
        changes,
    })
}

/// 暂停 / 恢复（幂等：已是目标状态时原样返回，不发事件）。
pub(crate) fn set_paused(
    conn: &Connection,
    id: &str,
    paused: bool,
    now: DateTime<Utc>,
) -> Result<Applied<ThreadScheduleDto>, ScheduleError> {
    let tx = begin(conn)?;
    let row = live(store::get(&tx, id)?).ok_or_else(|| not_found(id))?;
    let target = if paused {
        SCHEDULE_STATUS_PAUSED
    } else {
        SCHEDULE_STATUS_ACTIVE
    };
    if row.status == target {
        return Ok(Applied::quiet(schedule_dto(&row, now)));
    }
    let now_ms = now.timestamp_millis();
    if paused {
        store::set_status(&tx, &row.id, SCHEDULE_STATUS_PAUSED, None, now_ms)?;
        return finish(tx, &row.id, CHANGE_PAUSED, now);
    }
    let rule = Rule::parse(&row.rule_kind, &row.rule_expr).ok_or_else(|| {
        ScheduleError::new(codes::SCHEDULE_RULE_INVALID, "stored rule is unreadable")
    })?;
    let tz = tz::stored(&row.timezone);
    let after = DateTime::from_timestamp_millis(now_ms - row.jitter_ms).unwrap_or(now);
    match next_slot_after(&rule, &tz, row.created_at, after) {
        Some(slot) => {
            let next = slot.timestamp_millis() + row.jitter_ms;
            store::set_status(&tx, &row.id, SCHEDULE_STATUS_ACTIVE, Some(next), now_ms)?;
            finish(tx, &row.id, CHANGE_RESUMED, now)
        }
        None if rule.is_once() => resume_expired_once(tx, row, &rule, &tz, now),
        None => Err(ScheduleError::new(
            codes::SCHEDULE_RULE_INVALID,
            "the rule never fires",
        )),
    }
}

/// 提交并带上改后的 Dto 与一条定时项事件。
fn finish(
    tx: Transaction<'_>,
    id: &str,
    reason: &str,
    now: DateTime<Utc>,
) -> Result<Applied<ThreadScheduleDto>, ScheduleError> {
    let row = store::get(&tx, id)?.ok_or_else(|| not_found(id))?;
    tx.commit()?;
    Ok(Applied {
        value: schedule_dto(&row, now),
        changes: Changes {
            schedules: vec![schedule_changed(&row, reason)],
            runs: Vec::new(),
        },
    })
}

/// 单次项过点后恢复：记 skipped（到点时刻取原定时刻）、删行，返回删行前快照标 cancelled。
fn resume_expired_once(
    tx: Transaction<'_>,
    row: ScheduleRow,
    rule: &Rule,
    tz: &chrono_tz::Tz,
    now: DateTime<Utc>,
) -> Result<Applied<ThreadScheduleDto>, ScheduleError> {
    let now_ms = now.timestamp_millis();
    let due_at = next_slot_after(rule, tz, row.created_at, DateTime::<Utc>::MIN_UTC)
        .map_or(now_ms, |at| at.timestamp_millis());
    let run = new_run(&row, due_at, RUN_STATUS_SKIPPED, false, now_ms);
    let inserted = store_run::insert_or_ignore(&tx, &run)?;
    store::delete(&tx, &row.id)?;
    tx.commit()?;
    let snapshot = ScheduleRow {
        status: SCHEDULE_STATUS_CANCELLED.to_owned(),
        next_due_at: None,
        updated_at: now_ms,
        ..row
    };
    let mut changes = Changes {
        schedules: vec![schedule_changed(&snapshot, CHANGE_COMPLETED)],
        runs: Vec::new(),
    };
    if inserted {
        changes.runs.push(run_changed(&run));
    }
    Ok(Applied {
        value: schedule_dto(&snapshot, now),
        changes,
    })
}

#[cfg(test)]
#[path = "lifecycle_tests.rs"]
mod tests;
