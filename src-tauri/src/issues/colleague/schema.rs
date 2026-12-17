//! 同事接手（Q175-D6）的建表：`issue_colleague_task` 记一条任务与 UB 派任务的映射，
//! 一条任务至多一条（`issue_id` 主键），同一 share 至多映射到一条任务（`share_uuid` 唯一），
//! 「接受任务」与「加入待办」按它共用同一条任务。
//!
//! `issue_colleague_dispatch` 是派出前的临时预登记（见 [`super::dispatch_store`]）：调 UB 前先记下
//! `request_id`，重试沿用同一个；派出落库或撤回后删掉这一行。
//!
//! 本档必须可重复执行：合并时可能被顺延到更后的版本号，从已有这张表的库再跑一遍也不能出错，
//! 所以只用 `IF NOT EXISTS`，不加列；以后要加列先查 `pragma table_info`，列已在就跳过。

use rusqlite::Transaction;

pub const COLLEAGUE_TASK_TABLE: &str = "issue_colleague_task";
#[cfg(test)]
pub const COLLEAGUE_DISPATCH_TABLE: &str = "issue_colleague_dispatch";
/// v9（Q272③a）：接收方本机「开始做」的时间；只在本机，不发给 UB，远端状态一变就清空。
pub const STARTED_AT_COLUMN: &str = "started_at";

fn has_column(tx: &Transaction, table: &str, column: &str) -> rusqlite::Result<bool> {
    tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
        [table, column],
        |row| row.get(0),
    )
}

/// 给映射表加可空的 `started_at`，不回填；列已在就跳过（顺延到更后的版本号时可重跑）。
pub fn migrate_colleague_started_at(tx: &Transaction) -> rusqlite::Result<()> {
    if has_column(tx, COLLEAGUE_TASK_TABLE, STARTED_AT_COLUMN)? {
        return Ok(());
    }
    tx.execute_batch(&format!(
        "ALTER TABLE {COLLEAGUE_TASK_TABLE} ADD COLUMN {STARTED_AT_COLUMN} INTEGER;"
    ))
}

pub fn migrate_colleague_task_table(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS issue_colleague_task (
             issue_id           TEXT PRIMARY KEY REFERENCES issue (id),
             share_uuid         TEXT NOT NULL UNIQUE,
             request_id         TEXT NOT NULL,
             role               TEXT NOT NULL,
             assignee_user_uuid TEXT NOT NULL,
             assignee_display   TEXT NOT NULL DEFAULT '',
             status             TEXT NOT NULL,
             status_at          INTEGER NOT NULL,
             reason             TEXT,
             reason_code        TEXT,
             suggest_user_uuid  TEXT,
             submitted_summary  TEXT,
             created_at         INTEGER NOT NULL,
             updated_at         INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_issue_colleague_task_status
             ON issue_colleague_task (role, status);
         CREATE TABLE IF NOT EXISTS issue_colleague_dispatch (
             issue_id    TEXT PRIMARY KEY REFERENCES issue (id),
             request_id  TEXT NOT NULL,
             fingerprint TEXT NOT NULL,
             share_uuid  TEXT,
             created_at  INTEGER NOT NULL
         );",
    )
}
