//! 对话当前的红色错误条（v63 起，表 `thread_error_notice`）。
//!
//! 每个对话最多一行：前端错误条工厂生成的结构化报告（键 = 「复制详情」的行键，已在前端脱敏）
//! 原样存成 `report_json`，`conversation(action="status")` 读出后原样返回，保证与「复制详情」
//! 逐字段一致。错误条被关闭 / 被新一轮覆盖时前端清掉这一行。
//! v61 是 `thread_link`，v62 是 `thread_question`（P3a），本表占 v63。

use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};

use super::migration::write_schema_version;

pub const TABLE_THREAD_ERROR_NOTICE: &str = "thread_error_notice";
/// 与 `CREATE_THREAD_ERROR_NOTICE` 同步维护；`user_schema_contract` 用它校验已迁移库的列。
pub const THREAD_ERROR_NOTICE_COLUMNS: &[&str] = &[
    "thread_id",
    "stream_id",
    "code",
    "report_json",
    "created_at_ms",
    "updated_at_ms",
];
/// 报告 JSON 的字节上限：报告字段都已在前端白名单 + 截断，这里只防异常调用撑爆库。
pub const THREAD_ERROR_NOTICE_REPORT_MAX_BYTES: usize = 16 * 1024;

/// 本表迁移写入的 user.db 版本号（v62 是 thread_question）。
pub const SCHEMA_VERSION_THREAD_ERROR_NOTICE: u32 = 63;

const CREATE_THREAD_ERROR_NOTICE: &str = r"
CREATE TABLE IF NOT EXISTS thread_error_notice (
    thread_id     TEXT PRIMARY KEY,
    stream_id     TEXT NOT NULL DEFAULT '',
    code          TEXT NOT NULL DEFAULT '',
    report_json   TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    FOREIGN KEY (thread_id) REFERENCES thread(id) ON DELETE CASCADE
);
";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThreadErrorNoticeRow {
    pub thread_id: String,
    pub stream_id: String,
    pub code: String,
    pub report_json: String,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

/// v63：只建表。
pub(super) fn migrate_v62_to_v63(conn: &Connection) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    tx.execute_batch(CREATE_THREAD_ERROR_NOTICE)?;
    write_schema_version(&tx, SCHEMA_VERSION_THREAD_ERROR_NOTICE)?;
    tx.commit()
}

/// 写入或覆盖该对话的错误条。对话不存在（已删除 / 草稿未落库）时什么都不写，返回 false。
pub fn upsert(conn: &Connection, row: &ThreadErrorNoticeRow) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        "INSERT INTO thread_error_notice \
         (thread_id, stream_id, code, report_json, created_at_ms, updated_at_ms) \
         SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE EXISTS (SELECT 1 FROM thread WHERE id = ?1) \
         ON CONFLICT(thread_id) DO UPDATE SET stream_id = excluded.stream_id, \
         code = excluded.code, report_json = excluded.report_json, \
         created_at_ms = excluded.created_at_ms, updated_at_ms = excluded.updated_at_ms",
        params![
            row.thread_id,
            row.stream_id,
            row.code,
            row.report_json,
            row.created_at_ms,
            row.updated_at_ms
        ],
    )?;
    Ok(changed > 0)
}

pub fn get(conn: &Connection, thread_id: &str) -> rusqlite::Result<Option<ThreadErrorNoticeRow>> {
    conn.query_row(
        "SELECT thread_id, stream_id, code, report_json, created_at_ms, updated_at_ms \
         FROM thread_error_notice WHERE thread_id = ?1",
        [thread_id],
        |row| {
            Ok(ThreadErrorNoticeRow {
                thread_id: row.get(0)?,
                stream_id: row.get(1)?,
                code: row.get(2)?,
                report_json: row.get(3)?,
                created_at_ms: row.get(4)?,
                updated_at_ms: row.get(5)?,
            })
        },
    )
    .optional()
}

/// 错误条被关闭：只删这一行；返回是否删到。
pub fn clear(conn: &Connection, thread_id: &str) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        "DELETE FROM thread_error_notice WHERE thread_id = ?1",
        [thread_id],
    )?;
    Ok(changed > 0)
}

/// 删对话时随之清掉（`delete_thread` / `workspace_ops`）。
pub fn delete_thread(conn: &Connection, thread_id: &str) -> rusqlite::Result<usize> {
    conn.execute(
        "DELETE FROM thread_error_notice WHERE thread_id = ?1",
        [thread_id],
    )
}

#[cfg(test)]
#[path = "thread_error_notice_tests.rs"]
mod tests;
