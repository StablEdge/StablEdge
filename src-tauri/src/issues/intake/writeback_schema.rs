//! 回写来源（Q175-D4）的迁移：给回复队列 `issue_side_effect` 加两列与一个索引。
//!
//! - `kind`：副作用种类（拒绝通知 / 完成回写 / 接入回执），旧行一律是拒绝通知（迁移前队列里只有它）；
//! - `issue_id`：完成回写与接入回执所属的本机任务；拒绝通知没有任务，为 NULL；
//! - `idx_issue_side_effect_issue`：按任务查回写。
//!
//! 只依赖 v2（41-3）建的 `issue_side_effect`，不依赖其后任何版本的表或列。可重复执行：
//! 先查列是否已存在再加列，索引用 `IF NOT EXISTS`；只加列，不改写已有行。

use super::channel_constants::EFFECT_KIND_REJECT_NOTICE;
use rusqlite::Transaction;

const TABLE: &str = "issue_side_effect";
const COLUMN_KIND: &str = "kind";
const COLUMN_ISSUE_ID: &str = "issue_id";

fn has_column(tx: &Transaction, table: &str, column: &str) -> rusqlite::Result<bool> {
    tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
        [table, column],
        |row| row.get(0),
    )
}

pub fn migrate_side_effect_kind(tx: &Transaction) -> rusqlite::Result<()> {
    if !has_column(tx, TABLE, COLUMN_KIND)? {
        tx.execute_batch(&format!(
            "ALTER TABLE {TABLE} ADD COLUMN {COLUMN_KIND} TEXT NOT NULL
                 DEFAULT '{EFFECT_KIND_REJECT_NOTICE}';"
        ))?;
    }
    if !has_column(tx, TABLE, COLUMN_ISSUE_ID)? {
        tx.execute_batch(&format!(
            "ALTER TABLE {TABLE} ADD COLUMN {COLUMN_ISSUE_ID} TEXT;"
        ))?;
    }
    tx.execute_batch(&format!(
        "CREATE INDEX IF NOT EXISTS idx_issue_side_effect_issue
             ON {TABLE} ({COLUMN_ISSUE_ID}, {COLUMN_KIND});"
    ))
}
