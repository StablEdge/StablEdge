//! 投递相关的 `thread_schedule_run` 写入：待投递列表、认领租约、回填执行对话、开跑、释放、
//! 结算与认领失败。
//! 每条 UPDATE 都带状态条件，迟到 / 重复的调用改不到行（调用方据此判断幂等）。

use rusqlite::{params, Connection};

use super::store_run::RunRow;
use super::vocab::{RUN_STATUS_CLAIMED, RUN_STATUS_FAILED, RUN_STATUS_QUEUED, RUN_STATUS_RUNNING};
use crate::storage::db::thread_schedule::TABLE_THREAD_SCHEDULE_RUN;

/// 一次认领要写的租约字段。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Lease<'a> {
    pub owner: &'a str,
    pub until_ms: i64,
    pub started_at: i64,
    /// 开跑比到点晚过阈值时补标「延迟执行」（已标的保持）。
    pub late: bool,
}

/// 定时轮真正发出时要写的字段：租约从开跑重新计，`started_at` 改成实际开跑时刻。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Start<'a> {
    pub owner: &'a str,
    /// 发这一轮的对话，必须等于认领时定下的 `exec_thread_id`。
    pub exec_thread_id: &'a str,
    pub until_ms: i64,
    pub started_at: i64,
    /// 开跑比到点晚过阈值时补标「延迟执行」（已标的保持）。
    pub late: bool,
}

/// 一次结算要写的结果字段。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Settled<'a> {
    pub status: &'a str,
    pub error_code: Option<&'a str>,
    /// JSON 数组文本；没有被拦下的硬例外时为 `None`。
    pub attention_reason: Option<&'a str>,
    pub summary: Option<&'a str>,
    pub unread: bool,
    pub finished_at: i64,
}

/// 全部 queued 记录的 id，按到点时间升序（窗口归属由调用方过滤）。
pub(crate) fn queued_ids(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT id FROM {TABLE_THREAD_SCHEDULE_RUN} WHERE status = ?1 ORDER BY due_at, id"
    ))?;
    let ids = stmt.query_map([RUN_STATUS_QUEUED], |row| row.get(0))?;
    ids.collect()
}

/// queued → claimed 并写租约；已被认领 / 已结束时改不到行，返回 false。
pub(crate) fn lease(conn: &Connection, run: &RunRow, lease: &Lease<'_>) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        &format!(
            "UPDATE {TABLE_THREAD_SCHEDULE_RUN} SET status = ?2, lease_owner = ?3, \
             lease_until = ?4, started_at = ?5, delayed = (delayed OR ?6) \
             WHERE id = ?1 AND status = ?7"
        ),
        params![
            run.id,
            RUN_STATUS_CLAIMED,
            lease.owner,
            lease.until_ms,
            lease.started_at,
            lease.late,
            RUN_STATUS_QUEUED
        ],
    )?;
    Ok(changed > 0)
}

/// 新开对话建好后回填执行对话；租约已不归 `owner`（被回收）时返回 false。
pub(crate) fn set_exec_thread(
    conn: &Connection,
    run_id: &str,
    exec_thread_id: &str,
    owner: &str,
) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        &format!(
            "UPDATE {TABLE_THREAD_SCHEDULE_RUN} SET exec_thread_id = ?2 \
             WHERE id = ?1 AND status = ?3 AND lease_owner = ?4"
        ),
        params![run_id, exec_thread_id, RUN_STATUS_CLAIMED, owner],
    )?;
    Ok(changed > 0)
}

/// claimed → running：只改本进程持有、执行对话对得上的认领；改不到行返回 false。
pub(crate) fn start(conn: &Connection, run_id: &str, start: &Start<'_>) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        &format!(
            "UPDATE {TABLE_THREAD_SCHEDULE_RUN} SET status = ?2, lease_until = ?3, \
             started_at = ?4, delayed = (delayed OR ?5) \
             WHERE id = ?1 AND status = ?6 AND lease_owner = ?7 AND exec_thread_id = ?8"
        ),
        params![
            run_id,
            RUN_STATUS_RUNNING,
            start.until_ms,
            start.started_at,
            start.late,
            RUN_STATUS_CLAIMED,
            start.owner,
            start.exec_thread_id
        ],
    )?;
    Ok(changed > 0)
}

/// claimed → queued：放回本进程持有、还没发出的认领，清租约与开跑时刻。`exec_thread_id`
/// 保留：`new_thread` 去处已建好的对话下次认领接着用。改不到行返回 false。
pub(crate) fn release(conn: &Connection, run_id: &str, owner: &str) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        &format!(
            "UPDATE {TABLE_THREAD_SCHEDULE_RUN} SET status = ?2, lease_owner = NULL, \
             lease_until = NULL, started_at = NULL WHERE id = ?1 AND status = ?3 \
             AND lease_owner = ?4"
        ),
        params![run_id, RUN_STATUS_QUEUED, RUN_STATUS_CLAIMED, owner],
    )?;
    Ok(changed > 0)
}

/// claimed / running → 终态并清租约；已是终态（重复或迟到的结算）返回 false。
pub(crate) fn settle(
    conn: &Connection,
    run_id: &str,
    settled: &Settled<'_>,
) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        &format!(
            "UPDATE {TABLE_THREAD_SCHEDULE_RUN} SET status = ?2, error_code = ?3, \
             attention_reason = ?4, summary = ?5, unread = ?6, finished_at = ?7, \
             lease_owner = NULL, lease_until = NULL WHERE id = ?1 AND status IN (?8, ?9)"
        ),
        params![
            run_id,
            settled.status,
            settled.error_code,
            settled.attention_reason,
            settled.summary,
            settled.unread,
            settled.finished_at,
            RUN_STATUS_CLAIMED,
            RUN_STATUS_RUNNING
        ],
    )?;
    Ok(changed > 0)
}

/// 认领时发现投递不了（原对话已删、新对话没建成）：queued / claimed → failed（未读）。
pub(crate) fn fail_delivery(
    conn: &Connection,
    run_id: &str,
    error_code: &str,
    now_ms: i64,
) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        &format!(
            "UPDATE {TABLE_THREAD_SCHEDULE_RUN} SET status = ?2, error_code = ?3, \
             finished_at = ?4, unread = 1, lease_owner = NULL, lease_until = NULL \
             WHERE id = ?1 AND status IN (?5, ?6)"
        ),
        params![
            run_id,
            RUN_STATUS_FAILED,
            error_code,
            now_ms,
            RUN_STATUS_QUEUED,
            RUN_STATUS_CLAIMED
        ],
    )?;
    Ok(changed > 0)
}
