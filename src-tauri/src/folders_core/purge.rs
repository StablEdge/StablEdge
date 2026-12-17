//! 删对话、删项目时的连带清理：由调用方在自己的删除事务里调，提交前执行；表不存在（手工造的
//! 部分表旧库）时什么都不做、不算错。

use rusqlite::Connection;

use crate::storage::db::sidebar_folder_schema::{TABLE_SIDEBAR_FOLDER, TABLE_THREAD_FOLDER};

const HAS_TABLE_SQL: &str =
    "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = ?1";

fn has_table(conn: &Connection, table: &str) -> rusqlite::Result<bool> {
    conn.query_row(HAS_TABLE_SQL, [table], |row| row.get(0))
}

/// 清一条对话的归属。不广播：删对话本身已有 `threads_changed`，归属读的时候也会排除已删对话。
pub(crate) fn purge_thread(conn: &Connection, thread_id: &str) -> rusqlite::Result<()> {
    if has_table(conn, TABLE_THREAD_FOLDER)? {
        conn.execute(
            "DELETE FROM thread_folder WHERE thread_id = ?1",
            [thread_id],
        )?;
    }
    Ok(())
}

/// 清一个项目的分组与归属；返回有没有删到东西，调用方提交后据此调 [`super::notify_changed`]。
pub(crate) fn purge_workspace(conn: &Connection, workspace_id: &str) -> rusqlite::Result<bool> {
    if !has_table(conn, TABLE_SIDEBAR_FOLDER)? {
        return Ok(false);
    }
    let mut removed = 0;
    if has_table(conn, TABLE_THREAD_FOLDER)? {
        removed += conn.execute(
            "DELETE FROM thread_folder WHERE folder_id IN \
             (SELECT id FROM sidebar_folder WHERE workspace_uuid = ?1)",
            [workspace_id],
        )?;
    }
    removed += conn.execute(
        "DELETE FROM sidebar_folder WHERE workspace_uuid = ?1",
        [workspace_id],
    )?;
    Ok(removed > 0)
}
