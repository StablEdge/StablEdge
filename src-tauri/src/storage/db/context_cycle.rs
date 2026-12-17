//! 对话上下文周期（v51 起，表 `thread_context_cycle`）。
//!
//! 一个上下文周期从对话开始或一次压缩起算，到下一次压缩为止；周期内 system 的快照段不变。
//! 每个对话只存当前周期一行：周期编号、锚点（周期起点那条压缩摘要消息的指纹，新对话为空串）、
//! 快照段正文和基线。快照可能有几十 KB，所以不放进对话列表每次都整体读出的 `thread.meta_json`。
//! 规则见 `docs/prompt/用户消息Definition分段架构方案.md` §5.2。

use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};

use super::migration::write_schema_version;

pub const TABLE_THREAD_CONTEXT_CYCLE: &str = "thread_context_cycle";

const CREATE_THREAD_CONTEXT_CYCLE: &str = r"
CREATE TABLE IF NOT EXISTS thread_context_cycle (
    thread_id     TEXT PRIMARY KEY,
    cycle_id      TEXT NOT NULL,
    anchor        TEXT NOT NULL DEFAULT '',
    snapshot      TEXT NOT NULL,
    baseline_json TEXT NOT NULL DEFAULT '{}',
    started_at_ms INTEGER NOT NULL,
    FOREIGN KEY (thread_id) REFERENCES thread(id) ON DELETE CASCADE
);
";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContextCycle {
    pub cycle_id: String,
    pub anchor: String,
    pub snapshot: String,
    pub baseline_json: String,
    pub started_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CommitOutcome {
    Committed,
    /// 库里当前周期不是调用方以为的那个；`stored_cycle_id` 为空表示还没有周期。
    Conflict {
        stored_cycle_id: String,
    },
    ThreadMissing,
}

/// v51：只建表，不转换已有数据。旧对话第一次发送时按"周期开始"生成快照。
pub(super) fn migrate_v50_to_v51(conn: &Connection) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    tx.execute_batch(CREATE_THREAD_CONTEXT_CYCLE)?;
    write_schema_version(&tx, 51)?;
    tx.commit()
}

pub fn get(conn: &Connection, thread_id: &str) -> rusqlite::Result<Option<ContextCycle>> {
    conn.query_row(
        "SELECT cycle_id, anchor, snapshot, baseline_json, started_at_ms \
         FROM thread_context_cycle WHERE thread_id = ?1",
        [thread_id],
        |row| {
            Ok(ContextCycle {
                cycle_id: row.get(0)?,
                anchor: row.get(1)?,
                snapshot: row.get(2)?,
                baseline_json: row.get(3)?,
                started_at_ms: row.get(4)?,
            })
        },
    )
    .optional()
}

/// 以 `expected_cycle_id`（没有周期时为空串）为 CAS 期望值写入新周期。
///
/// 重发完全相同的周期视为成功，供调用方在响应丢失后重试。
pub fn commit(
    conn: &Connection,
    thread_id: &str,
    expected_cycle_id: &str,
    cycle: &ContextCycle,
) -> rusqlite::Result<CommitOutcome> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let thread_exists: bool = tx.query_row(
        "SELECT COUNT(*) > 0 FROM thread WHERE id = ?1",
        [thread_id],
        |row| row.get(0),
    )?;
    if !thread_exists {
        return Ok(CommitOutcome::ThreadMissing);
    }
    let stored = get(&tx, thread_id)?;
    if stored.as_ref() == Some(cycle) {
        return Ok(CommitOutcome::Committed);
    }
    let stored_cycle_id = stored.map(|row| row.cycle_id).unwrap_or_default();
    if stored_cycle_id != expected_cycle_id {
        return Ok(CommitOutcome::Conflict { stored_cycle_id });
    }
    tx.execute(
        "INSERT OR REPLACE INTO thread_context_cycle \
         (thread_id, cycle_id, anchor, snapshot, baseline_json, started_at_ms) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            thread_id,
            cycle.cycle_id,
            cycle.anchor,
            cycle.snapshot,
            cycle.baseline_json,
            cycle.started_at_ms
        ],
    )?;
    tx.commit()?;
    Ok(CommitOutcome::Committed)
}

/// 分叉时子对话沿用父对话的当前周期，第一轮的 system 才与父对话逐字节相同、能借用父对话的缓存。
/// 父对话没有周期时什么都不做。
pub fn copy(conn: &Connection, from_thread_id: &str, to_thread_id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO thread_context_cycle \
         (thread_id, cycle_id, anchor, snapshot, baseline_json, started_at_ms) \
         SELECT ?2, cycle_id, anchor, snapshot, baseline_json, started_at_ms \
         FROM thread_context_cycle WHERE thread_id = ?1",
        params![from_thread_id, to_thread_id],
    )?;
    Ok(())
}

#[cfg(test)]
#[path = "context_cycle_tests.rs"]
mod tests;
