//! 会话级记忆（v58 起，表 `thread_memory`）：只属于一个对话的约定，随对话删除。
//!
//! 只做行读写；正文校验、条数 / 总字数上限与修订号比较在 `crate::recall::thread_memory`。
//! 设计见 `docs/mode/会话级记忆与记忆卡片档位.md` §4。

use rusqlite::{params, Connection, Row, Transaction, TransactionBehavior};

use super::migration::write_schema_version;

pub const TABLE_THREAD_MEMORY: &str = "thread_memory";
/// 与 `CREATE_THREAD_MEMORY` 同步维护；`user_schema_contract` 用它校验已迁移库的列。
pub const THREAD_MEMORY_COLUMNS: &[&str] = &[
    "id",
    "thread_id",
    "text",
    "revision",
    "created_at_ms",
    "updated_at_ms",
];

const CREATE_THREAD_MEMORY: &str = r"
CREATE TABLE IF NOT EXISTS thread_memory (
    id            TEXT PRIMARY KEY,
    thread_id     TEXT NOT NULL,
    text          TEXT NOT NULL,
    revision      INTEGER NOT NULL DEFAULT 1,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_thread_memory_thread
    ON thread_memory (thread_id, created_at_ms);
";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThreadMemoryRow {
    pub id: String,
    pub thread_id: String,
    pub text: String,
    pub revision: i64,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

const SELECT_COLUMNS: &str = "id, thread_id, text, revision, created_at_ms, updated_at_ms";

fn from_row(row: &Row<'_>) -> rusqlite::Result<ThreadMemoryRow> {
    Ok(ThreadMemoryRow {
        id: row.get(0)?,
        thread_id: row.get(1)?,
        text: row.get(2)?,
        revision: row.get(3)?,
        created_at_ms: row.get(4)?,
        updated_at_ms: row.get(5)?,
    })
}

/// v58：只建表。
pub(super) fn migrate_v57_to_v58(conn: &Connection) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    tx.execute_batch(CREATE_THREAD_MEMORY)?;
    write_schema_version(&tx, 58)?;
    tx.commit()
}

/// 一个对话的全部条目，按写入先后。
pub fn list(conn: &Connection, thread_id: &str) -> rusqlite::Result<Vec<ThreadMemoryRow>> {
    let mut statement = conn.prepare(&format!(
        "SELECT {SELECT_COLUMNS} FROM thread_memory WHERE thread_id = ?1 \
         ORDER BY created_at_ms, id"
    ))?;
    let rows = statement.query_map([thread_id], from_row)?;
    rows.collect()
}

pub fn insert(conn: &Connection, row: &ThreadMemoryRow) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO thread_memory (id, thread_id, text, revision, created_at_ms, updated_at_ms) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            row.id,
            row.thread_id,
            row.text,
            row.revision,
            row.created_at_ms,
            row.updated_at_ms,
        ],
    )?;
    Ok(())
}

/// 修订号对得上才改；返回是否改到。
pub fn update_text(
    conn: &Connection,
    thread_id: &str,
    id: &str,
    expected_revision: i64,
    text: &str,
    now_ms: i64,
) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        "UPDATE thread_memory SET text = ?1, revision = revision + 1, updated_at_ms = ?2 \
         WHERE id = ?3 AND thread_id = ?4 AND revision = ?5",
        params![text, now_ms, id, thread_id, expected_revision],
    )?;
    Ok(changed == 1)
}

/// 修订号对得上才删；返回是否删到。
pub fn delete(
    conn: &Connection,
    thread_id: &str,
    id: &str,
    expected_revision: i64,
) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        "DELETE FROM thread_memory WHERE id = ?1 AND thread_id = ?2 AND revision = ?3",
        params![id, thread_id, expected_revision],
    )?;
    Ok(changed == 1)
}

/// 删对话时随之清掉（`delete_thread` / `workspace_ops`）。
pub fn delete_thread(conn: &Connection, thread_id: &str) -> rusqlite::Result<usize> {
    conn.execute(
        "DELETE FROM thread_memory WHERE thread_id = ?1",
        [thread_id],
    )
}

#[cfg(test)]
#[path = "thread_memory_tests.rs"]
mod tests;
