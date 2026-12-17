//! 交付后保留、可续聊的子代理空闲实例（v55 起，表 `subagent_idle_instance`）。
//!
//! sidecar 在内存里保留空闲实例的续跑模板，同时经 `/secure/subagent-idle` 落一份到这里；应用重启后
//! 主 Agent 追问或用户续聊时 sidecar 按需从这里重建模板（方案 5e「空闲实例持久化」）。`payload_json`
//! 是 sidecar 的不透明 JSON（实例身份、预设与覆盖项、档位、标题、报告键、分支、编码后的对话状态），
//! 宿主只按 `(parent_thread_id, instance_thread_id)` 存取。超过 [`IDLE_TTL_MS`] 没人续用的行在每次
//! 读写时清掉；对话删除时随对话一起删。

use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};

use super::migration::write_schema_version;

pub const TABLE_SUBAGENT_IDLE_INSTANCE: &str = "subagent_idle_instance";
/// 与 `CREATE_SUBAGENT_IDLE_INSTANCE` 同步维护；`user_schema_contract` 用它校验已迁移库的列。
pub const SUBAGENT_IDLE_INSTANCE_COLUMNS: &[&str] = &[
    "parent_thread_id",
    "instance_thread_id",
    "worker_ids_json",
    "payload_json",
    "idle_since_ms",
    "updated_at_ms",
];
/// 与 sidecar `IDLE_INSTANCE_TTL_SECONDS` 相同：2 小时没人续用就回收。
pub const IDLE_TTL_MS: i64 = 2 * 60 * 60 * 1000;

const CREATE_SUBAGENT_IDLE_INSTANCE: &str = r"
CREATE TABLE IF NOT EXISTS subagent_idle_instance (
    parent_thread_id   TEXT NOT NULL,
    instance_thread_id TEXT NOT NULL,
    worker_ids_json    TEXT NOT NULL,
    payload_json       TEXT NOT NULL,
    idle_since_ms      INTEGER NOT NULL,
    updated_at_ms      INTEGER NOT NULL,
    PRIMARY KEY (parent_thread_id, instance_thread_id)
);
";

/// 列表项：不带 payload，sidecar 据 `worker_ids` 把任一轮的 worker_id 映射到实例。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IdleSummary {
    pub instance_thread_id: String,
    pub worker_ids_json: String,
    pub idle_since_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IdleRow {
    pub parent_thread_id: String,
    pub instance_thread_id: String,
    pub worker_ids_json: String,
    pub payload_json: String,
    pub idle_since_ms: i64,
}

/// v55：只建表。
pub(super) fn migrate_v54_to_v55(conn: &Connection) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    tx.execute_batch(CREATE_SUBAGENT_IDLE_INSTANCE)?;
    write_schema_version(&tx, 55)?;
    tx.commit()
}

/// 同一实例再次交付时覆盖成最新一轮。
pub fn upsert(conn: &Connection, row: &IdleRow, now_ms: i64) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO subagent_idle_instance (
            parent_thread_id, instance_thread_id, worker_ids_json, payload_json,
            idle_since_ms, updated_at_ms
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(parent_thread_id, instance_thread_id) DO UPDATE SET
            worker_ids_json = excluded.worker_ids_json,
            payload_json = excluded.payload_json,
            idle_since_ms = excluded.idle_since_ms,
            updated_at_ms = excluded.updated_at_ms",
        params![
            row.parent_thread_id,
            row.instance_thread_id,
            row.worker_ids_json,
            row.payload_json,
            row.idle_since_ms,
            now_ms
        ],
    )?;
    Ok(())
}

pub fn list_thread(
    conn: &Connection,
    parent_thread_id: &str,
) -> rusqlite::Result<Vec<IdleSummary>> {
    let mut stmt = conn.prepare(
        "SELECT instance_thread_id, worker_ids_json, idle_since_ms FROM subagent_idle_instance \
         WHERE parent_thread_id = ?1 ORDER BY idle_since_ms, instance_thread_id",
    )?;
    let rows = stmt.query_map([parent_thread_id], |row| {
        Ok(IdleSummary {
            instance_thread_id: row.get(0)?,
            worker_ids_json: row.get(1)?,
            idle_since_ms: row.get(2)?,
        })
    })?;
    rows.collect()
}

pub fn get(
    conn: &Connection,
    parent_thread_id: &str,
    instance_thread_id: &str,
) -> rusqlite::Result<Option<IdleRow>> {
    conn.query_row(
        "SELECT parent_thread_id, instance_thread_id, worker_ids_json, payload_json, idle_since_ms \
         FROM subagent_idle_instance WHERE parent_thread_id = ?1 AND instance_thread_id = ?2",
        params![parent_thread_id, instance_thread_id],
        |row| {
            Ok(IdleRow {
                parent_thread_id: row.get(0)?,
                instance_thread_id: row.get(1)?,
                worker_ids_json: row.get(2)?,
                payload_json: row.get(3)?,
                idle_since_ms: row.get(4)?,
            })
        },
    )
    .optional()
}

pub fn delete(
    conn: &Connection,
    parent_thread_id: &str,
    instance_thread_id: &str,
) -> rusqlite::Result<bool> {
    let removed = conn.execute(
        "DELETE FROM subagent_idle_instance WHERE parent_thread_id = ?1 AND instance_thread_id = ?2",
        params![parent_thread_id, instance_thread_id],
    )?;
    Ok(removed > 0)
}

/// 对话删除时调用。
pub fn delete_thread(conn: &Connection, parent_thread_id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM subagent_idle_instance WHERE parent_thread_id = ?1",
        [parent_thread_id],
    )?;
    Ok(())
}

/// 删掉空闲超过 [`IDLE_TTL_MS`] 的行，返回删了几行。
pub fn prune(conn: &Connection, now_ms: i64) -> rusqlite::Result<usize> {
    conn.execute(
        "DELETE FROM subagent_idle_instance WHERE idle_since_ms < ?1",
        [now_ms - IDLE_TTL_MS],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::db::open_user_db;
    use tempfile::tempdir;

    fn row(instance: &str, idle_since_ms: i64) -> IdleRow {
        IdleRow {
            parent_thread_id: "parent".into(),
            instance_thread_id: instance.into(),
            worker_ids_json: r#"["w1"]"#.into(),
            payload_json: r#"{"name":"researcher"}"#.into(),
            idle_since_ms,
        }
    }

    #[test]
    fn upsert_list_get_delete_and_prune() {
        let dir = tempdir().unwrap();
        let conn = open_user_db(dir.path()).unwrap();
        let now = 10 * IDLE_TTL_MS;
        upsert(&conn, &row("subagent-a", now), now).unwrap();
        let mut newer = row("subagent-a", now + 1);
        newer.worker_ids_json = r#"["w1","w2"]"#.into();
        upsert(&conn, &newer, now + 1).unwrap();
        upsert(&conn, &row("subagent-old", now - IDLE_TTL_MS - 1), now).unwrap();

        let listed = list_thread(&conn, "parent").unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(get(&conn, "parent", "subagent-a").unwrap(), Some(newer));

        assert_eq!(prune(&conn, now).unwrap(), 1);
        assert!(get(&conn, "parent", "subagent-old").unwrap().is_none());
        assert!(delete(&conn, "parent", "subagent-a").unwrap());
        assert!(!delete(&conn, "parent", "subagent-a").unwrap());

        upsert(&conn, &row("subagent-b", now), now).unwrap();
        delete_thread(&conn, "parent").unwrap();
        assert!(list_thread(&conn, "parent").unwrap().is_empty());
    }
}
