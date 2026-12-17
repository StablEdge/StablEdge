//! 对话未发出消息 `thread_outbox`（Q-286-3，0.4.6 开库补建，不升 user.db 版本）。
//!
//! 用户在输入框直接发送时，前端先把这条消息写进来（pending），宿主确认送达（流槽已登记）即删；
//! 送达确认前失败（对话忙、sidecar 不可达等）改记 failed，输入框上方显示「未发出」，可重发 /
//! 编辑 / 删除；重启后仍在，不自动重发。
//!
//! - 建表：[`ensure_table`] 在 `open_user_db_inner` 开库时幂等执行，失败只记 warn、不阻止开库
//!   （读写本表的命令随之报存储不可用，前端照常发送）。为降级兼容没有升 `USER_SCHEMA_VERSION`：
//!   旧版打开新库会忽略这张表。以后升版本时并入正规迁移。
//! - 不加外键：新对话首条消息写入时 thread 行可能还没落库。删对话 / 删项目的逐表删除链显式调用
//!   [`delete_thread`]；开库时再清一次超过 [`OUTBOX_ORPHAN_TTL_MS`] 的孤儿行。
//! - 每个对话最多 [`OUTBOX_MAX_PER_THREAD`] 条，超出时删最老的 failed 条。

use rusqlite::{params, Connection};

/// 单条正文与附带字段合计的字节上限；输入框原文本身上限 100k 字符，这里只防异常调用撑爆库。
pub const OUTBOX_ENTRY_MAX_BYTES: usize = 256 * 1024;
/// 每个对话保留的未发出条数上限。
pub const OUTBOX_MAX_PER_THREAD: i64 = 20;
/// 对话已不存在的孤儿行保留时长（7 天）：给「新对话首条消息写入后 thread 行才落库」留足余量。
pub const OUTBOX_ORPHAN_TTL_MS: i64 = 7 * 24 * 60 * 60 * 1000;

pub const STATUS_PENDING: &str = "pending";
pub const STATUS_FAILED: &str = "failed";

/// 列清单由测试里的 `THREAD_OUTBOX_COLUMNS` 对照校验，改列时两边一起改。
const CREATE_THREAD_OUTBOX: &str = r"
CREATE TABLE IF NOT EXISTS thread_outbox (
    id              TEXT PRIMARY KEY,
    thread_id       TEXT NOT NULL,
    options_json    TEXT NOT NULL,
    draft_text      TEXT NOT NULL,
    hints_json      TEXT,
    quoted_text     TEXT,
    status          TEXT NOT NULL,
    last_error_code TEXT,
    attempts        INTEGER NOT NULL DEFAULT 0,
    created_at_ms   INTEGER NOT NULL,
    updated_at_ms   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_thread_outbox_thread ON thread_outbox(thread_id, created_at_ms);
";

const SQL_SWEEP_ORPHANS: &str = "DELETE FROM thread_outbox WHERE created_at_ms < ?1 \
     AND thread_id NOT IN (SELECT id FROM thread)";
const SQL_PUT: &str = "INSERT INTO thread_outbox (id, thread_id, options_json, draft_text, \
     hints_json, quoted_text, status, last_error_code, attempts, created_at_ms, updated_at_ms) \
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?8, NULL, 0, ?7, ?7) \
     ON CONFLICT(id) DO UPDATE SET options_json = excluded.options_json, \
     draft_text = excluded.draft_text, hints_json = excluded.hints_json, \
     quoted_text = excluded.quoted_text, status = excluded.status, \
     updated_at_ms = excluded.updated_at_ms";
const SQL_PRUNE_THREAD: &str = "DELETE FROM thread_outbox WHERE status = ?3 AND id IN \
     (SELECT id FROM thread_outbox WHERE thread_id = ?1 \
      ORDER BY created_at_ms DESC, id DESC LIMIT -1 OFFSET ?2)";
const SQL_LIST: &str = "SELECT id, thread_id, options_json, draft_text, hints_json, quoted_text, \
     status, last_error_code, attempts, created_at_ms, updated_at_ms \
     FROM thread_outbox WHERE thread_id = ?1 ORDER BY created_at_ms, id";
const SQL_MARK_FAILED: &str = "UPDATE thread_outbox SET status = ?4, last_error_code = ?2, \
     attempts = attempts + 1, updated_at_ms = ?3 WHERE id = ?1";
const SQL_DELETE: &str = "DELETE FROM thread_outbox WHERE id = ?1";
const SQL_DELETE_THREAD: &str = "DELETE FROM thread_outbox WHERE thread_id = ?1";

/// 写入时由调用方给的字段（状态、次数、时间由本模块管）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutboxPut {
    pub id: String,
    pub thread_id: String,
    pub options_json: String,
    pub draft_text: String,
    pub hints_json: Option<String>,
    pub quoted_text: Option<String>,
}

impl OutboxPut {
    /// 正文与附带字段合计字节数，对照 [`OUTBOX_ENTRY_MAX_BYTES`]。
    pub fn payload_bytes(&self) -> usize {
        let optional = |value: &Option<String>| value.as_deref().map_or(0, str::len);
        self.options_json.len()
            + self.draft_text.len()
            + optional(&self.hints_json)
            + optional(&self.quoted_text)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutboxRow {
    pub id: String,
    pub thread_id: String,
    pub options_json: String,
    pub draft_text: String,
    pub hints_json: Option<String>,
    pub quoted_text: Option<String>,
    pub status: String,
    pub last_error_code: Option<String>,
    pub attempts: i64,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

/// 开库时幂等建表并清孤儿行；失败只记 warn，不阻止开库。
pub fn ensure_table(conn: &Connection) {
    let result = conn.execute_batch(CREATE_THREAD_OUTBOX).and_then(|()| {
        let cutoff = now_ms().saturating_sub(OUTBOX_ORPHAN_TTL_MS);
        conn.execute(SQL_SWEEP_ORPHANS, [cutoff]).map(|_| ())
    });
    if let Err(error) = result {
        tracing::warn!(%error, "ensure thread_outbox failed; unsent messages will not persist");
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or_default()
}

/// 写入（或重发时覆盖）一条，状态置 pending；随后按对话上限修剪最老的 failed 条。
pub fn put(conn: &Connection, entry: &OutboxPut, now: i64) -> rusqlite::Result<()> {
    conn.execute(
        SQL_PUT,
        params![
            entry.id,
            entry.thread_id,
            entry.options_json,
            entry.draft_text,
            entry.hints_json,
            entry.quoted_text,
            now,
            STATUS_PENDING
        ],
    )?;
    conn.execute(
        SQL_PRUNE_THREAD,
        params![entry.thread_id, OUTBOX_MAX_PER_THREAD, STATUS_FAILED],
    )?;
    Ok(())
}

pub fn list(conn: &Connection, thread_id: &str) -> rusqlite::Result<Vec<OutboxRow>> {
    let mut stmt = conn.prepare(SQL_LIST)?;
    let rows = stmt.query_map([thread_id], |row| {
        Ok(OutboxRow {
            id: row.get(0)?,
            thread_id: row.get(1)?,
            options_json: row.get(2)?,
            draft_text: row.get(3)?,
            hints_json: row.get(4)?,
            quoted_text: row.get(5)?,
            status: row.get(6)?,
            last_error_code: row.get(7)?,
            attempts: row.get(8)?,
            created_at_ms: row.get(9)?,
            updated_at_ms: row.get(10)?,
        })
    })?;
    rows.collect()
}

/// 送达确认前失败：记错误码、次数加一；条目不存在（已删）时什么都不做，返回 false。
pub fn mark_failed(conn: &Connection, id: &str, code: &str, now: i64) -> rusqlite::Result<bool> {
    Ok(conn.execute(SQL_MARK_FAILED, params![id, code, now, STATUS_FAILED])? > 0)
}

/// 送达或用户删除；幂等，返回是否删到。
pub fn delete(conn: &Connection, id: &str) -> rusqlite::Result<bool> {
    Ok(conn.execute(SQL_DELETE, [id])? > 0)
}

/// 删对话 / 删项目时随之清掉（`thread_db::delete` / `workspace_thread_purge`）。
pub fn delete_thread(conn: &Connection, thread_id: &str) -> rusqlite::Result<usize> {
    conn.execute(SQL_DELETE_THREAD, [thread_id])
}

#[cfg(test)]
#[path = "thread_outbox_tests.rs"]
mod tests;
