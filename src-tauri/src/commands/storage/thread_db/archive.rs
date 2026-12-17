//! 对话归档状态的读写（0.4.7）：`thread.archived_at`，毫秒，`NULL` = 没归档。
//!
//! 只有这里写这一列。`upsert_thread` 的 INSERT 与 ON CONFLICT 都不碰它，保存消息、改标题、旧版程序
//! 的整行写入都不会把归档状态清掉（列的来历见 `storage::db::archive_columns`）。

use rusqlite::{params, Connection, OptionalExtension};

/// 只改「存在、非隐藏、状态确实要变」的行；已归档再归档不改时间，没归档再恢复不动库。
const SQL_SET_ARCHIVED_AT: &str = "UPDATE thread SET archived_at = ?2 \
     WHERE id = ?1 AND is_hidden = 0 AND (archived_at IS NULL) <> (?2 IS NULL)";

/// 把一批对话设为归档（`Some(毫秒)`）或恢复（`None`），返回这次实际改了状态的 id（按入参顺序）。
///
/// 不存在的 id、隐藏线程（`is_hidden = 1`，子代理执行线）、已是目标状态的一律跳过、不报错；入参里
/// 重复的 id 第二次不会再命中，返回值不重复。整批在一个 IMMEDIATE 事务里写（调用方已在事务里时沿用）。
pub(in crate::commands::storage) fn set_threads_archived(
    conn: &Connection,
    ids: &[String],
    archived_at: Option<i64>,
) -> rusqlite::Result<Vec<String>> {
    if conn.is_autocommit() {
        return crate::storage::db::busy::immediate_with_retry(conn, |tx| {
            set_threads_archived(tx, ids, archived_at)
        });
    }
    let mut stmt = conn.prepare(SQL_SET_ARCHIVED_AT)?;
    let mut changed = Vec::new();
    for id in ids {
        if stmt.execute(params![id, archived_at])? > 0 {
            changed.push(id.clone());
        }
    }
    Ok(changed)
}

/// 读一条对话的归档时间：外层 `None` = 对话不存在，`Some(None)` = 存在但没归档。
pub(in crate::commands::storage) fn thread_archived_at(
    conn: &Connection,
    id: &str,
) -> rusqlite::Result<Option<Option<i64>>> {
    conn.query_row(
        "SELECT archived_at FROM thread WHERE id = ?1",
        [id],
        |row| row.get::<_, Option<i64>>(0),
    )
    .optional()
}

#[cfg(test)]
#[path = "archive_tests.rs"]
mod tests;
