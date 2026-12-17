//! `thread_schedule` 表的读写（只管 SQL，规则在 [`super::service`] / [`super::tick`]）。
//! 列序与 [`THREAD_SCHEDULE_COLUMNS`] 一致，读行按下标取。

use rusqlite::{params, Connection, OptionalExtension, Row};

use super::vocab::{
    EXPR_PREFIX_AT, RULE_KIND_ONCE, SCHEDULE_STATUS_ACTIVE, SCHEDULE_STATUS_CANCELLED,
    SCHEDULE_STATUS_PAUSED,
};
use crate::storage::db::thread_schedule::{TABLE_THREAD_SCHEDULE, THREAD_SCHEDULE_COLUMNS};

/// 一行定时项（与表列一一对应）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ScheduleRow {
    pub id: String,
    pub thread_id: String,
    pub workspace_id: Option<String>,
    pub title: String,
    pub prompt: String,
    pub rule_kind: String,
    pub rule_expr: String,
    pub timezone: String,
    pub target: String,
    pub permission_profile: String,
    pub status: String,
    pub next_due_at: Option<i64>,
    pub jitter_ms: i64,
    pub run_count: i64,
    pub last_run_at: Option<i64>,
    pub last_run_status: Option<String>,
    pub confirmed_at: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

/// 一次触发后要写回定时项的字段。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RunRecorded<'a> {
    pub id: &'a str,
    pub next_due_at: Option<i64>,
    pub last_run_at: i64,
    pub last_run_status: &'a str,
    /// skipped 不计入「已运行 N 次」。
    pub counted: bool,
    pub now_ms: i64,
}

fn select_sql(tail: &str) -> String {
    format!(
        "SELECT {} FROM {TABLE_THREAD_SCHEDULE} {tail}",
        THREAD_SCHEDULE_COLUMNS.join(", ")
    )
}

fn from_row(row: &Row<'_>) -> rusqlite::Result<ScheduleRow> {
    Ok(ScheduleRow {
        id: row.get(0)?,
        thread_id: row.get(1)?,
        workspace_id: row.get(2)?,
        title: row.get(3)?,
        prompt: row.get(4)?,
        rule_kind: row.get(5)?,
        rule_expr: row.get(6)?,
        timezone: row.get(7)?,
        target: row.get(8)?,
        permission_profile: row.get(9)?,
        status: row.get(10)?,
        next_due_at: row.get(11)?,
        jitter_ms: row.get(12)?,
        run_count: row.get(13)?,
        last_run_at: row.get(14)?,
        last_run_status: row.get(15)?,
        confirmed_at: row.get(16)?,
        created_at: row.get(17)?,
        updated_at: row.get(18)?,
    })
}

fn collect(
    conn: &Connection,
    sql: &str,
    args: impl rusqlite::Params,
) -> rusqlite::Result<Vec<ScheduleRow>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(args, from_row)?;
    rows.collect()
}

pub(crate) fn insert(conn: &Connection, row: &ScheduleRow) -> rusqlite::Result<()> {
    let placeholders: Vec<String> = (1..=THREAD_SCHEDULE_COLUMNS.len())
        .map(|index| format!("?{index}"))
        .collect();
    let sql = format!(
        "INSERT INTO {TABLE_THREAD_SCHEDULE} ({}) VALUES ({})",
        THREAD_SCHEDULE_COLUMNS.join(", "),
        placeholders.join(", ")
    );
    conn.execute(
        &sql,
        params![
            row.id,
            row.thread_id,
            row.workspace_id,
            row.title,
            row.prompt,
            row.rule_kind,
            row.rule_expr,
            row.timezone,
            row.target,
            row.permission_profile,
            row.status,
            row.next_due_at,
            row.jitter_ms,
            row.run_count,
            row.last_run_at,
            row.last_run_status,
            row.confirmed_at,
            row.created_at,
            row.updated_at,
        ],
    )?;
    Ok(())
}

pub(crate) fn get(conn: &Connection, id: &str) -> rusqlite::Result<Option<ScheduleRow>> {
    conn.query_row(&select_sql("WHERE id = ?1"), [id], from_row)
        .optional()
}

/// 列表：`thread_id` 为空列出全部；`include_inactive` 为 false 时只给 active 与 paused。
/// 按 `next_due_at` 升序，没有下次时间的排最后，同值按创建时间。
pub(crate) fn list(
    conn: &Connection,
    thread_id: Option<&str>,
    include_inactive: bool,
) -> rusqlite::Result<Vec<ScheduleRow>> {
    let sql = select_sql(
        "WHERE (?1 IS NULL OR thread_id = ?1) AND (?2 OR status IN (?3, ?4)) \
         ORDER BY next_due_at IS NULL, next_due_at, created_at, id",
    );
    collect(
        conn,
        &sql,
        params![
            thread_id,
            include_inactive,
            SCHEDULE_STATUS_ACTIVE,
            SCHEDULE_STATUS_PAUSED
        ],
    )
}

/// 活跃（active + paused）定时项个数；`thread_id` 为空数全局。
pub(crate) fn count_live(conn: &Connection, thread_id: Option<&str>) -> rusqlite::Result<u32> {
    conn.query_row(
        &format!(
            "SELECT COUNT(*) FROM {TABLE_THREAD_SCHEDULE} \
             WHERE (?1 IS NULL OR thread_id = ?1) AND status IN (?2, ?3)"
        ),
        params![thread_id, SCHEDULE_STATUS_ACTIVE, SCHEDULE_STATUS_PAUSED],
        |row| row.get(0),
    )
}

/// 改状态与下次时间（暂停 / 恢复 / 取消）。返回是否改到了行。
pub(crate) fn set_status(
    conn: &Connection,
    id: &str,
    status: &str,
    next_due_at: Option<i64>,
    now_ms: i64,
) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        &format!(
            "UPDATE {TABLE_THREAD_SCHEDULE} SET status = ?2, next_due_at = ?3, updated_at = ?4 \
             WHERE id = ?1"
        ),
        params![id, status, next_due_at, now_ms],
    )?;
    Ok(changed > 0)
}

/// 只改下次时间（绝对单次按时区数据重算）。
pub(crate) fn set_next_due(
    conn: &Connection,
    id: &str,
    next_due_at: Option<i64>,
    now_ms: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        &format!(
            "UPDATE {TABLE_THREAD_SCHEDULE} SET next_due_at = ?2, updated_at = ?3 WHERE id = ?1"
        ),
        params![id, next_due_at, now_ms],
    )?;
    Ok(())
}

/// 触发后推进：写下次时间、上次运行，入队的计一次。
pub(crate) fn record_run(conn: &Connection, run: &RunRecorded<'_>) -> rusqlite::Result<()> {
    conn.execute(
        &format!(
            "UPDATE {TABLE_THREAD_SCHEDULE} SET next_due_at = ?2, last_run_at = ?3, \
             last_run_status = ?4, run_count = run_count + ?5, updated_at = ?6 WHERE id = ?1"
        ),
        params![
            run.id,
            run.next_due_at,
            run.last_run_at,
            run.last_run_status,
            i64::from(run.counted),
            run.now_ms
        ],
    )?;
    Ok(())
}

/// 运行记录状态变了（中断恢复 / 认领 / 结算），且它仍是该项的「上次运行」时同步过去。
/// 返回是否改到了定时项（单次项已删行、或已有更新一次的运行时为 false）。
pub(crate) fn sync_last_run_status(
    conn: &Connection,
    id: &str,
    due_at: i64,
    status: &str,
) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        &format!(
            "UPDATE {TABLE_THREAD_SCHEDULE} SET last_run_status = ?3 \
             WHERE id = ?1 AND last_run_at = ?2"
        ),
        params![id, due_at, status],
    )?;
    Ok(changed > 0)
}

pub(crate) fn delete(conn: &Connection, id: &str) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        &format!("DELETE FROM {TABLE_THREAD_SCHEDULE} WHERE id = ?1"),
        [id],
    )?;
    Ok(changed > 0)
}

/// 已到点的 active 项（paused / cancelled 不入队）。
pub(crate) fn due(conn: &Connection, now_ms: i64) -> rusqlite::Result<Vec<ScheduleRow>> {
    collect(
        conn,
        &select_sql(
            "WHERE status = ?1 AND next_due_at IS NOT NULL AND next_due_at <= ?2 \
             ORDER BY next_due_at, id",
        ),
        params![SCHEDULE_STATUS_ACTIVE, now_ms],
    )
}

/// 需要按当前时区数据重算 `next_due_at` 的 active 绝对单次项（`once` + `at:`）。
pub(crate) fn active_wall_clock_once(conn: &Connection) -> rusqlite::Result<Vec<ScheduleRow>> {
    collect(
        conn,
        &select_sql("WHERE status = ?1 AND rule_kind = ?2 AND substr(rule_expr, 1, ?3) = ?4"),
        params![
            SCHEDULE_STATUS_ACTIVE,
            RULE_KIND_ONCE,
            i64::try_from(EXPR_PREFIX_AT.len()).unwrap_or_default(),
            EXPR_PREFIX_AT
        ],
    )
}

/// 对话删除的级联：删掉该对话名下全部定时项，返回被删的行（供广播）。
pub(crate) fn delete_for_thread(
    conn: &Connection,
    thread_id: &str,
) -> rusqlite::Result<Vec<ScheduleRow>> {
    let rows = collect(conn, &select_sql("WHERE thread_id = ?1"), [thread_id])?;
    conn.execute(
        &format!("DELETE FROM {TABLE_THREAD_SCHEDULE} WHERE thread_id = ?1"),
        [thread_id],
    )?;
    Ok(rows)
}

/// 保留策略：已取消且最后改动早于 `before_ms` 的项物理删除。
pub(crate) fn prune_cancelled(conn: &Connection, before_ms: i64) -> rusqlite::Result<usize> {
    conn.execute(
        &format!("DELETE FROM {TABLE_THREAD_SCHEDULE} WHERE status = ?1 AND updated_at < ?2"),
        params![SCHEDULE_STATUS_CANCELLED, before_ms],
    )
}
