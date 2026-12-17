//! 0.4.7 项目与对话归档：`workspace.archived_at`、`thread.archived_at` 两列。
//!
//! * **语义**：`workspace.archived_at` 是 RFC3339 文本（与 `created_at` / `last_opened_at` 同格式），
//!   `thread.archived_at` 是毫秒整数（与 `thread.created_at` / `updated_at` 同格式）；`NULL` 表示没归档。
//!   归档项目不写名下对话的 `archived_at`，项目下的对话由前端按项目状态一起收起。
//! * **开库幂等补列**：不走版本迁移、不升 `USER_SCHEMA_VERSION`，由 [`ensure_archive_columns`] 在开库
//!   校验时补齐（先查 `pragma_table_info`，IMMEDIATE 事务内复查，同进程多次开库、多连接并发开库都只加
//!   一次）。与 `plugin_permission_declined.rs`、`thread_question_mirror.rs` 的 `card_kind` 同一做法，
//!   以后升 schema 版本时应并入正规迁移。两列各自判断，只加了一列就被打断时下次开库补另一列。
//! * **没有表时跳过**：手工造的部分表旧库可能没有 `workspace` / `thread`；没有表就没有列可补。
//! * **降级兼容**：旧版不认识这两列。它的 SQL 都按列名读写，INSERT 不写这两列就是 `NULL`。旧版
//!   `upsert_thread` 的 `ON CONFLICT` 不碰 `thread.archived_at`，对话归档状态保留；旧版
//!   `workspace_upsert` 是 `INSERT OR REPLACE`，在旧版里打开过的项目会被清成未归档（可接受，见
//!   `docs/data-lifecycle.md`「归档（0.4.7）」）。

use rusqlite::{Connection, Transaction, TransactionBehavior};

pub const COLUMN_ARCHIVED_AT: &str = "archived_at";
const TABLE_WORKSPACE: &str = "workspace";
const TABLE_THREAD: &str = "thread";
const ADD_WORKSPACE_ARCHIVED_AT: &str = "ALTER TABLE workspace ADD COLUMN archived_at TEXT NULL";
const ADD_THREAD_ARCHIVED_AT: &str = "ALTER TABLE thread ADD COLUMN archived_at INTEGER NULL";

/// 需要补的列：`(表名, ALTER 语句)`。列名统一是 [`COLUMN_ARCHIVED_AT`]。
const ARCHIVE_COLUMNS: &[(&str, &str)] = &[
    (TABLE_WORKSPACE, ADD_WORKSPACE_ARCHIVED_AT),
    (TABLE_THREAD, ADD_THREAD_ARCHIVED_AT),
];

fn has_table(conn: &Connection, table: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = ?1",
        [table],
        |row| row.get(0),
    )
}

fn has_archived_at(conn: &Connection, table: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT COUNT(*) > 0 FROM pragma_table_info(?1) WHERE name = ?2",
        [table, COLUMN_ARCHIVED_AT],
        |row| row.get(0),
    )
}

fn ensure_column(conn: &Connection, table: &str, alter: &str) -> rusqlite::Result<()> {
    if !has_table(conn, table)? || has_archived_at(conn, table)? {
        return Ok(());
    }
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    // 拿到写锁后复查：并发开库时另一条连接可能刚加完。
    if !has_archived_at(&tx, table)? {
        tx.execute_batch(alter)?;
    }
    tx.commit()
}

/// 开库幂等补齐两列 `archived_at`；已有时只读不写，表不存在时跳过、不建表。表存在而补列失败时原样
/// 返回，由开库报错（补不上时读写这一列的 SQL 都会失败，不如在开库时就暴露）。
pub fn ensure_archive_columns(conn: &Connection) -> rusqlite::Result<()> {
    for (table, alter) in ARCHIVE_COLUMNS {
        ensure_column(conn, table, alter)?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "archive_columns_tests.rs"]
mod tests;
