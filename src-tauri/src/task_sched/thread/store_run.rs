//! `thread_schedule_run` 表的读写（收件箱、入队、中断恢复、保留策略、对话删除级联）。
//! 列序与 [`THREAD_SCHEDULE_RUN_COLUMNS`] 一致，读行按下标取。

use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Row};

use super::codes::THREAD_SCHEDULE_RUN_INTERRUPTED;
use super::constants::{
    MS_PER_DAY, THREAD_SCHEDULE_RUN_RETENTION_DAYS, THREAD_SCHEDULE_RUN_RETENTION_MAX_ROWS,
};
use super::vocab::{
    RUN_STATUS_CANCELLED, RUN_STATUS_CLAIMED, RUN_STATUS_FAILED, RUN_STATUS_QUEUED,
    RUN_STATUS_RUNNING, RUN_TERMINAL_STATUSES,
};
use crate::storage::db::thread_schedule::{TABLE_THREAD_SCHEDULE_RUN, THREAD_SCHEDULE_RUN_COLUMNS};

/// 一行运行记录（与表列一一对应）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RunRow {
    pub id: String,
    pub schedule_id: String,
    pub source_thread_id: String,
    pub exec_thread_id: Option<String>,
    pub title_snapshot: String,
    pub prompt_snapshot: String,
    pub target: String,
    pub permission_profile: String,
    pub due_at: i64,
    pub started_at: Option<i64>,
    pub finished_at: Option<i64>,
    pub status: String,
    pub delayed: bool,
    pub error_code: Option<String>,
    /// JSON 数组文本（被拦下的硬例外 kind）。
    pub attention_reason: Option<String>,
    pub summary: Option<String>,
    pub unread: bool,
    pub lease_owner: Option<String>,
    pub lease_until: Option<i64>,
}

fn select_sql(tail: &str) -> String {
    format!(
        "SELECT {} FROM {TABLE_THREAD_SCHEDULE_RUN} {tail}",
        THREAD_SCHEDULE_RUN_COLUMNS.join(", ")
    )
}

fn from_row(row: &Row<'_>) -> rusqlite::Result<RunRow> {
    Ok(RunRow {
        id: row.get(0)?,
        schedule_id: row.get(1)?,
        source_thread_id: row.get(2)?,
        exec_thread_id: row.get(3)?,
        title_snapshot: row.get(4)?,
        prompt_snapshot: row.get(5)?,
        target: row.get(6)?,
        permission_profile: row.get(7)?,
        due_at: row.get(8)?,
        started_at: row.get(9)?,
        finished_at: row.get(10)?,
        status: row.get(11)?,
        delayed: row.get::<_, i64>(12)? != 0,
        error_code: row.get(13)?,
        attention_reason: row.get(14)?,
        summary: row.get(15)?,
        unread: row.get::<_, i64>(16)? != 0,
        lease_owner: row.get(17)?,
        lease_until: row.get(18)?,
    })
}

fn collect(
    conn: &Connection,
    sql: &str,
    args: impl rusqlite::Params,
) -> rusqlite::Result<Vec<RunRow>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(args, from_row)?;
    rows.collect()
}

/// `?first, ?first+1, …`：终态列表的占位符。
fn terminal_placeholders(first: usize) -> String {
    (first..first + RUN_TERMINAL_STATUSES.len())
        .map(|index| format!("?{index}"))
        .collect::<Vec<_>>()
        .join(", ")
}

/// 同一槽位（`schedule_id` + `due_at`）只入一条；已存在时返回 false。
pub(crate) fn insert_or_ignore(conn: &Connection, run: &RunRow) -> rusqlite::Result<bool> {
    let placeholders: Vec<String> = (1..=THREAD_SCHEDULE_RUN_COLUMNS.len())
        .map(|index| format!("?{index}"))
        .collect();
    let sql = format!(
        "INSERT OR IGNORE INTO {TABLE_THREAD_SCHEDULE_RUN} ({}) VALUES ({})",
        THREAD_SCHEDULE_RUN_COLUMNS.join(", "),
        placeholders.join(", ")
    );
    let changed = conn.execute(
        &sql,
        params![
            run.id,
            run.schedule_id,
            run.source_thread_id,
            run.exec_thread_id,
            run.title_snapshot,
            run.prompt_snapshot,
            run.target,
            run.permission_profile,
            run.due_at,
            run.started_at,
            run.finished_at,
            run.status,
            run.delayed,
            run.error_code,
            run.attention_reason,
            run.summary,
            run.unread,
            run.lease_owner,
            run.lease_until,
        ],
    )?;
    Ok(changed > 0)
}

pub(crate) fn get(conn: &Connection, id: &str) -> rusqlite::Result<Option<RunRow>> {
    conn.query_row(&select_sql("WHERE id = ?1"), [id], from_row)
        .optional()
}

fn get_all(conn: &Connection, ids: &[String]) -> rusqlite::Result<Vec<RunRow>> {
    let mut rows = Vec::with_capacity(ids.len());
    for id in ids {
        if let Some(row) = get(conn, id)? {
            rows.push(row);
        }
    }
    Ok(rows)
}

fn ids_where(conn: &Connection, condition: &str, arg: &str) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT id FROM {TABLE_THREAD_SCHEDULE_RUN} WHERE {condition}"
    ))?;
    let ids = stmt.query_map([arg], |row| row.get(0))?;
    ids.collect()
}

/// 一页运行记录：按 `due_at` 降序，`before` 为上一页最后一条的 `due_at`（不含）。
pub(crate) fn page(
    conn: &Connection,
    unread_only: bool,
    limit: u32,
    before: Option<i64>,
) -> rusqlite::Result<Vec<RunRow>> {
    collect(
        conn,
        &select_sql(
            "WHERE (?1 = 0 OR unread = 1) AND (?2 IS NULL OR due_at < ?2) \
             ORDER BY due_at DESC, id DESC LIMIT ?3",
        ),
        params![unread_only, before, limit],
    )
}

pub(crate) fn unread_total(conn: &Connection) -> rusqlite::Result<u32> {
    conn.query_row(
        &format!("SELECT COUNT(*) FROM {TABLE_THREAD_SCHEDULE_RUN} WHERE unread = 1"),
        [],
        |row| row.get(0),
    )
}

/// 标为已读：`ids` 为空表示全部未读。返回实际改动的行（改动后的值）。
pub(crate) fn mark_read(conn: &Connection, ids: &[String]) -> rusqlite::Result<Vec<RunRow>> {
    let targets: Vec<String> = if ids.is_empty() {
        let mut stmt = conn.prepare(&format!(
            "SELECT id FROM {TABLE_THREAD_SCHEDULE_RUN} WHERE unread = 1"
        ))?;
        let all = stmt.query_map([], |row| row.get(0))?;
        all.collect::<rusqlite::Result<_>>()?
    } else {
        ids.to_vec()
    };
    let mut changed = Vec::with_capacity(targets.len());
    for id in targets {
        let updated = conn.execute(
            &format!(
                "UPDATE {TABLE_THREAD_SCHEDULE_RUN} SET unread = 0 WHERE id = ?1 AND unread = 1"
            ),
            [&id],
        )?;
        if updated > 0 {
            changed.push(id);
        }
    }
    get_all(conn, &changed)
}

/// claimed / running 里租约持有者不是本进程（上一个进程留下的）或租约已过期（认领窗口重载 /
/// 崩溃、没来得及结算）的记 failed + `INTERRUPTED`，不重跑。
pub(crate) fn recover_interrupted(
    conn: &Connection,
    process_owner: &str,
    now_ms: i64,
) -> rusqlite::Result<Vec<RunRow>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT id FROM {TABLE_THREAD_SCHEDULE_RUN} WHERE status IN (?1, ?2) \
         AND (lease_owner IS NULL OR lease_owner <> ?3 OR lease_until < ?4)"
    ))?;
    let ids: Vec<String> = stmt
        .query_map(
            params![
                RUN_STATUS_CLAIMED,
                RUN_STATUS_RUNNING,
                process_owner,
                now_ms
            ],
            |row| row.get(0),
        )?
        .collect::<rusqlite::Result<_>>()?;
    for id in &ids {
        conn.execute(
            &format!(
                "UPDATE {TABLE_THREAD_SCHEDULE_RUN} SET status = ?2, error_code = ?3, \
                 finished_at = ?4, unread = 1, lease_owner = NULL, lease_until = NULL WHERE id = ?1"
            ),
            params![
                id,
                RUN_STATUS_FAILED,
                THREAD_SCHEDULE_RUN_INTERRUPTED,
                now_ms
            ],
        )?;
    }
    get_all(conn, &ids)
}

/// 保留策略：终态记录超过 [`THREAD_SCHEDULE_RUN_RETENTION_DAYS`] 天的删掉，余下只留最新的
/// [`THREAD_SCHEDULE_RUN_RETENTION_MAX_ROWS`] 条（按完成时间，没有完成时间的按到点时间）。
pub(crate) fn prune(conn: &Connection, now_ms: i64) -> rusqlite::Result<usize> {
    let cutoff = now_ms - THREAD_SCHEDULE_RUN_RETENTION_DAYS * MS_PER_DAY;
    let by_age = format!(
        "DELETE FROM {TABLE_THREAD_SCHEDULE_RUN} WHERE status IN ({}) \
         AND COALESCE(finished_at, due_at) < ?1",
        terminal_placeholders(2)
    );
    let mut age_args: Vec<rusqlite::types::Value> = vec![cutoff.into()];
    age_args.extend(RUN_TERMINAL_STATUSES.iter().map(|s| (*s).to_owned().into()));
    let aged = conn.execute(&by_age, params_from_iter(age_args))?;
    let by_count = format!(
        "DELETE FROM {TABLE_THREAD_SCHEDULE_RUN} WHERE status IN ({list}) AND id NOT IN ( \
         SELECT id FROM {TABLE_THREAD_SCHEDULE_RUN} WHERE status IN ({list}) \
         ORDER BY COALESCE(finished_at, due_at) DESC, id DESC LIMIT ?1)",
        list = terminal_placeholders(2)
    );
    let mut count_args: Vec<rusqlite::types::Value> =
        vec![THREAD_SCHEDULE_RUN_RETENTION_MAX_ROWS.into()];
    count_args.extend(RUN_TERMINAL_STATUSES.iter().map(|s| (*s).to_owned().into()));
    let overflow = conn.execute(&by_count, params_from_iter(count_args))?;
    Ok(aged + overflow)
}

/// 对话删除的级联：记录保留；在该对话里执行过的记录 `exec_thread_id` 置空，该对话名下还没
/// 投递的 queued 记录改为 cancelled 并标已读。返回改动后的行（供广播）。
pub(crate) fn cascade_thread(
    conn: &Connection,
    thread_id: &str,
    now_ms: i64,
) -> rusqlite::Result<Vec<RunRow>> {
    let mut ids = ids_where(conn, "exec_thread_id = ?1", thread_id)?;
    conn.execute(
        &format!(
            "UPDATE {TABLE_THREAD_SCHEDULE_RUN} SET exec_thread_id = NULL WHERE exec_thread_id = ?1"
        ),
        [thread_id],
    )?;
    ids.extend(cancel_queued_ids(
        conn,
        COLUMN_SOURCE_THREAD,
        thread_id,
        now_ms,
    )?);
    ids.sort();
    ids.dedup();
    get_all(conn, &ids)
}

/// 定时项被取消：它名下还没投递的 queued 记录改为 cancelled 并标已读。返回改动后的行。
pub(crate) fn cancel_queued_for_schedule(
    conn: &Connection,
    schedule_id: &str,
    now_ms: i64,
) -> rusqlite::Result<Vec<RunRow>> {
    let ids = cancel_queued_ids(conn, COLUMN_SCHEDULE, schedule_id, now_ms)?;
    get_all(conn, &ids)
}

const COLUMN_SOURCE_THREAD: &str = "source_thread_id";
pub(crate) const COLUMN_SCHEDULE: &str = "schedule_id";

/// `column = value` 的 queued 记录 → cancelled、已读；返回被改的 id。
fn cancel_queued_ids(
    conn: &Connection,
    column: &str,
    value: &str,
    now_ms: i64,
) -> rusqlite::Result<Vec<String>> {
    let condition = format!("{column} = ?1 AND status = '{RUN_STATUS_QUEUED}'");
    let ids = ids_where(conn, &condition, value)?;
    conn.execute(
        &format!(
            "UPDATE {TABLE_THREAD_SCHEDULE_RUN} SET status = ?2, unread = 0, finished_at = ?3 \
             WHERE {column} = ?1 AND status = ?4"
        ),
        params![value, RUN_STATUS_CANCELLED, now_ms, RUN_STATUS_QUEUED],
    )?;
    Ok(ids)
}
