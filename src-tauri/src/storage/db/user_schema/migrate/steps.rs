//! `user.db` 迁移链里的手写步骤：需要读表结构的条件迁移（v7 / v26 / v33 / v45）与列级 repair。

use super::super::*;

pub(super) fn migrate_v6_to_v7(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(&format!(
        r"
CREATE TABLE IF NOT EXISTS {TABLE_MEMORY_ENTRY} (
    id             TEXT PRIMARY KEY,
    scope          TEXT NOT NULL,
    workspace_uuid TEXT,
    text           TEXT NOT NULL,
    created_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS {INDEX_MEMORY_SCOPE_WORKSPACE_CREATED}
ON {TABLE_MEMORY_ENTRY}(scope, workspace_uuid, created_at);
CREATE TABLE IF NOT EXISTS {TABLE_MEMORY_IMPORT} (
    source_key TEXT PRIMARY KEY,
    source_hash TEXT NOT NULL,
    imported_at INTEGER NOT NULL
);
"
    ))
}

// v26：会话当前计费用量分段。NULL 表示旧版本尚未建立分段；历史调用记录
// 不在 user.db，故这里只持久“后续请求应继承哪一段”，不回写任何计费事实。
pub(super) fn thread_columns(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut statement = conn.prepare("PRAGMA table_info(thread)")?;
    let columns = statement
        .query_map([], |row| row.get(1))?
        .collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(columns)
}

pub(super) fn migrate_v25_to_v26(conn: &Connection) -> rusqlite::Result<()> {
    let thread_exists: bool = conn.query_row(
        "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type='table' AND name='thread'",
        [],
        |row| row.get(0),
    )?;
    if thread_exists {
        let columns = thread_columns(conn)?;
        if !columns.iter().any(|column| column == "usage_segment_id") {
            conn.execute("ALTER TABLE thread ADD COLUMN usage_segment_id TEXT", [])?;
        }
        if !columns.iter().any(|column| column == "mode_signature") {
            conn.execute("ALTER TABLE thread ADD COLUMN mode_signature TEXT", [])?;
        }
    }
    Ok(())
}

/// v45：`skill_registry.sync_error`——sidecar 上一轮 `discover_skills` 对该 Skill 目录的解析
/// 失败原因（空串 = 正常）。目录仍在但 sidecar 没列出来的行不再被 `remove_stale_sidecar_rows`
/// 物理删除（那会丢掉 `uuid`，进而让企业清单对账把它当"原件已删"），改为记这一列并禁用。
pub(super) fn migrate_v44_to_v45(conn: &Connection) -> rusqlite::Result<()> {
    let transaction = conn.unchecked_transaction()?;
    repair_skill_registry_sync_error_column(&transaction)?;
    write_schema_version(&transaction, 45)?;
    transaction.commit()
}

/// 幂等补 `skill_registry.sync_error` 列。表不存在（只建了部分表的遗留 / 测试库）时
/// 什么都不做，与其他列级 repair 一样只修"有表缺列"。
pub(crate) fn repair_skill_registry_sync_error_column(conn: &Connection) -> rusqlite::Result<()> {
    let table_exists: bool = conn.query_row(
        "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type='table' AND name='skill_registry'",
        [],
        |row| row.get(0),
    )?;
    if !table_exists {
        return Ok(());
    }
    let has_column = conn
        .prepare("PRAGMA table_info(skill_registry)")?
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<String>>>()?
        .iter()
        .any(|column| column == "sync_error");
    if !has_column {
        conn.execute_batch(
            "ALTER TABLE skill_registry ADD COLUMN sync_error TEXT NOT NULL DEFAULT '';",
        )?;
    }
    Ok(())
}

/// v33：重新执行所有已知可安全补齐的 audit/receipt 列 repair，并把最终列契约
/// 提升为每次 open 都验证的运行时不变量。
pub(super) fn migrate_v32_to_v33(conn: &Connection) -> rusqlite::Result<()> {
    let transaction = conn.unchecked_transaction()?;
    crate::storage::db::rule_proposal_schema::repair_rule_proposal_columns(&transaction)?;
    crate::storage::db::memory_schema::repair_memory_columns(&transaction)?;
    crate::storage::db::plugin_schema::repair_plugin_worker_tables(&transaction)?;
    crate::storage::db::quota_schema::repair_quota_v24_shape(&transaction)?;
    crate::storage::db::quota_schema::repair_quota_v25_shape(&transaction)?;
    write_schema_version(&transaction, 33)?;
    transaction.commit()
}
