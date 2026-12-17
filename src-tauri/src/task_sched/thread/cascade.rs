//! 对话删除的级联：删掉该对话名下的定时项；运行记录保留（快照列继续显示），在该对话里执行过的
//! `exec_thread_id` 置空，还没投递的 queued 记录改为 cancelled。
//!
//! 两个入口与问题表一致：单条删除走 [`on_thread_deleted`]（自己广播），删工作区在自己的事务里
//! 调 [`cascade_thread_deleted`]，提交后再 [`super::events::notify`]。
//!
//! 定时项被用户删除（`lifecycle::delete`）时，它名下的运行记录由 [`delete_settled_for_schedule`] 一并删掉。

use rusqlite::{params, Connection};

use super::dto::{run_changed, schedule_changed};
use super::events::{notify, Changes};
use super::store;
use super::store_run::{self, COLUMN_SCHEDULE};
use super::vocab::{
    CHANGE_CANCELLED, RUN_STATUS_CLAIMED, RUN_STATUS_RUNNING, SCHEDULE_STATUS_CANCELLED,
};
use crate::storage::db::thread_schedule::TABLE_THREAD_SCHEDULE_RUN;

/// 只改库不广播；表不存在（旧库）由调用方按「已删」容错。
pub(crate) fn cascade_thread_deleted(
    conn: &Connection,
    thread_id: &str,
    now_ms: i64,
) -> rusqlite::Result<Changes> {
    let removed = store::delete_for_thread(conn, thread_id)?;
    let runs = store_run::cascade_thread(conn, thread_id, now_ms)?;
    Ok(Changes {
        schedules: removed
            .iter()
            .filter(|row| row.status != SCHEDULE_STATUS_CANCELLED)
            .map(|row| schedule_changed(row, CHANGE_CANCELLED))
            .collect(),
        runs: runs.iter().map(run_changed).collect(),
    })
}

/// 单条对话删除时的级联并广播（与 `thread_question::service::on_thread_deleted` 同一时机）。
pub(crate) fn on_thread_deleted(conn: &Connection, thread_id: &str) -> rusqlite::Result<()> {
    let now_ms = chrono::Utc::now().timestamp_millis();
    let changes = cascade_thread_deleted(conn, thread_id, now_ms)?;
    notify(&changes);
    Ok(())
}

/// 定时项被用户删除：它名下的记录一并物理删除，只留还在 claimed / running 的（等结算后照常进收件箱）。
/// 返回删掉的条数。
pub(crate) fn delete_settled_for_schedule(
    conn: &Connection,
    schedule_id: &str,
) -> rusqlite::Result<usize> {
    conn.execute(
        &format!(
            "DELETE FROM {TABLE_THREAD_SCHEDULE_RUN} WHERE {COLUMN_SCHEDULE} = ?1 \
             AND status NOT IN (?2, ?3)"
        ),
        params![schedule_id, RUN_STATUS_CLAIMED, RUN_STATUS_RUNNING],
    )
}
