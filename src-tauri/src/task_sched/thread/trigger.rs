//! 触发一条到期定时项：决定补跑 / 跳过、写运行记录、推进或删除定时项；以及绝对单次按时区数据
//! 重算 `next_due_at`。都在调用方的事务里执行，只改库、返回要广播的事件。
//!
//! 错过语义（用户 11-11 定）：最近一个已过点的槽位距今不超过 [`THREAD_SCHEDULE_MISSED_MAX_AGE_DAYS`]
//! 天就补跑一次（晚于 [`THREAD_SCHEDULE_DELAYED_THRESHOLD_SECONDS`] 秒标 `delayed`），更早的只记
//! 一条 skipped；中间错过的槽位不逐个补。下次时间从「现在」往后推，一次收敛到未来。

use chrono::{DateTime, Utc};

use super::calendar::next_slot_after;
use super::constants::{
    MS_PER_DAY, MS_PER_SECOND, THREAD_SCHEDULE_DELAYED_THRESHOLD_SECONDS,
    THREAD_SCHEDULE_MISSED_MAX_AGE_DAYS,
};
use super::dto::{run_changed, schedule_changed};
use super::events::Changes;
use super::rule::Rule;
use super::store::{self, RunRecorded, ScheduleRow};
use super::store_run::{self, RunRow};
use super::tz::{self, wall_clock_to_utc};
use super::vocab::{
    CHANGE_COMPLETED, CHANGE_UPDATED, RUN_ID_PREFIX, RUN_STATUS_QUEUED, RUN_STATUS_SKIPPED,
    TARGET_ORIGIN_THREAD,
};

fn instant(ms: i64) -> Option<DateTime<Utc>> {
    DateTime::from_timestamp_millis(ms)
}

/// 为定时项新建一条运行记录（未入库）。投递回原对话的记录一开始就带上执行对话。
pub(crate) fn new_run(
    row: &ScheduleRow,
    due_at: i64,
    status: &str,
    delayed: bool,
    now_ms: i64,
) -> RunRow {
    let finished = status == RUN_STATUS_SKIPPED;
    RunRow {
        id: format!("{RUN_ID_PREFIX}{}", uuid::Uuid::new_v4().simple()),
        schedule_id: row.id.clone(),
        source_thread_id: row.thread_id.clone(),
        exec_thread_id: (row.target == TARGET_ORIGIN_THREAD).then(|| row.thread_id.clone()),
        title_snapshot: row.title.clone(),
        prompt_snapshot: row.prompt.clone(),
        target: row.target.clone(),
        permission_profile: row.permission_profile.clone(),
        due_at,
        started_at: None,
        finished_at: finished.then_some(now_ms),
        status: status.to_owned(),
        delayed,
        error_code: None,
        attention_reason: None,
        summary: None,
        unread: true,
        lease_owner: None,
        lease_until: None,
    }
}

/// 不晚于 `now_ms` 的最近一个槽位（不含 jitter），从落库的槽位起、最多回看到补跑窗口前。
fn latest_missed_slot(
    rule: &Rule,
    row: &ScheduleRow,
    tz: &chrono_tz::Tz,
    stored_slot: i64,
    now_ms: i64,
) -> i64 {
    if rule.is_once() {
        return stored_slot;
    }
    let window_start = now_ms - THREAD_SCHEDULE_MISSED_MAX_AGE_DAYS * MS_PER_DAY - row.jitter_ms;
    let mut latest = stored_slot;
    let mut probe = instant(stored_slot.max(window_start));
    while let Some(after) = probe {
        match next_slot_after(rule, tz, row.created_at, after) {
            Some(next) if next.timestamp_millis() + row.jitter_ms <= now_ms => {
                latest = next.timestamp_millis();
                probe = Some(next);
            }
            _ => break,
        }
    }
    latest
}

/// 触发一条已到点的 active 项。规则读不出来时清掉下次时间（不再空转），记 warn。
pub(crate) fn fire(
    conn: &rusqlite::Connection,
    row: &ScheduleRow,
    now_ms: i64,
) -> rusqlite::Result<Changes> {
    let mut changes = Changes::default();
    let Some(stored_next) = row.next_due_at else {
        return Ok(changes);
    };
    let Some(rule) = Rule::parse(&row.rule_kind, &row.rule_expr) else {
        tracing::warn!(id = %row.id, "thread_schedule.rule_unreadable");
        store::set_next_due(conn, &row.id, None, now_ms)?;
        changes
            .schedules
            .push(schedule_changed(row, CHANGE_UPDATED));
        return Ok(changes);
    };
    let tz = tz::stored(&row.timezone);
    let slot = latest_missed_slot(&rule, row, &tz, stored_next - row.jitter_ms, now_ms);
    let due_at = slot + row.jitter_ms;
    let missed_cutoff = now_ms - THREAD_SCHEDULE_MISSED_MAX_AGE_DAYS * MS_PER_DAY;
    let (status, delayed) = if due_at < missed_cutoff {
        (RUN_STATUS_SKIPPED, false)
    } else {
        let late = now_ms - due_at > THREAD_SCHEDULE_DELAYED_THRESHOLD_SECONDS * MS_PER_SECOND;
        (RUN_STATUS_QUEUED, late)
    };
    let run = new_run(row, due_at, status, delayed, now_ms);
    let inserted = store_run::insert_or_ignore(conn, &run)?;
    if inserted {
        changes.runs.push(run_changed(&run));
    }
    if rule.is_once() {
        store::delete(conn, &row.id)?;
        changes
            .schedules
            .push(schedule_changed(row, CHANGE_COMPLETED));
        return Ok(changes);
    }
    let next = instant(now_ms - row.jitter_ms)
        .and_then(|after| next_slot_after(&rule, &tz, row.created_at, after))
        .map(|slot| slot.timestamp_millis() + row.jitter_ms);
    if next.is_none() {
        tracing::warn!(id = %row.id, "thread_schedule.no_next_slot");
    }
    store::record_run(
        conn,
        &RunRecorded {
            id: &row.id,
            next_due_at: next,
            last_run_at: due_at,
            last_run_status: status,
            counted: inserted && status == RUN_STATUS_QUEUED,
            now_ms,
        },
    )?;
    changes
        .schedules
        .push(schedule_changed(row, CHANGE_UPDATED));
    Ok(changes)
}

/// 绝对单次（`at:` + IANA 时区）的 `next_due_at` 是派生值：按当前时区数据重算，变了才写。
pub(crate) fn recompute_wall_clock(
    conn: &rusqlite::Connection,
    now_ms: i64,
) -> rusqlite::Result<Changes> {
    let mut changes = Changes::default();
    for row in store::active_wall_clock_once(conn)? {
        let Some(Rule::At(wall)) = Rule::parse(&row.rule_kind, &row.rule_expr) else {
            continue;
        };
        let derived = wall_clock_to_utc(&tz::stored(&row.timezone), wall)
            .map(|at| at.timestamp_millis() + row.jitter_ms);
        if derived != row.next_due_at {
            store::set_next_due(conn, &row.id, derived, now_ms)?;
            changes
                .schedules
                .push(schedule_changed(&row, CHANGE_UPDATED));
        }
    }
    Ok(changes)
}
