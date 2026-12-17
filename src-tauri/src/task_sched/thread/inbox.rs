//! 运行记录收件箱：分页与标已读（UI 命令用）。

use rusqlite::Connection;

use super::constants::THREAD_SCHEDULE_RUNS_PAGE_MAX;
use super::dto::{run_changed, run_dto};
use super::events::{Applied, Changes};
use super::store_run;
use super::types::{RunsPage, ScheduleError};

/// `limit` 为 0 或超过 [`THREAD_SCHEDULE_RUNS_PAGE_MAX`] 时取上限。
pub(crate) fn page_limit(limit: u32) -> u32 {
    if limit == 0 {
        THREAD_SCHEDULE_RUNS_PAGE_MAX
    } else {
        limit.min(THREAD_SCHEDULE_RUNS_PAGE_MAX)
    }
}

/// 一页：按 `due_at` 降序；取满一页时 `next_before` 为最后一条的 `due_at`。
pub(crate) fn runs_page(
    conn: &Connection,
    unread_only: bool,
    limit: u32,
    before: Option<i64>,
) -> Result<RunsPage, ScheduleError> {
    let limit = page_limit(limit);
    let rows = store_run::page(conn, unread_only, limit, before)?;
    let full = u32::try_from(rows.len()).is_ok_and(|count| count >= limit);
    Ok(RunsPage {
        next_before: rows.last().filter(|_| full).map(|row| row.due_at),
        items: rows.iter().map(run_dto).collect(),
        unread_total: store_run::unread_total(conn)?,
    })
}

/// 标已读：`run_ids` 为空表示全部。返回实际改动的条数。
pub(crate) fn mark_read(
    conn: &Connection,
    run_ids: &[String],
) -> Result<Applied<u32>, ScheduleError> {
    let changed = store_run::mark_read(conn, run_ids)?;
    Ok(Applied {
        value: u32::try_from(changed.len()).unwrap_or(u32::MAX),
        changes: Changes {
            schedules: Vec::new(),
            runs: changed.iter().map(run_changed).collect(),
        },
    })
}
