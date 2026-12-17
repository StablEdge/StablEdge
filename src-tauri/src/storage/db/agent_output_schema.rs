//! `user.db.output` 最终产物记录迁移。

use super::migration::write_schema_version;
use rusqlite::Connection;

const OUTPUT_SCHEMA_VERSION_V15: u32 = 15;
const OUTPUT_SCHEMA_VERSION_V19: u32 = 19;

/// 最终产物表。
const TABLE_OUTPUT: &str = "output";
/// v14→v15 重建时旧表的临时名（见 `MIGRATE_V14_TO_V15`）。
pub(super) const TABLE_OUTPUT_V15_STAGING: &str = "output_v1_unused";
/// v15 新表才有的列：据此判断现存的 `output` 是旧表还是已建好的新表。
const OUTPUT_V15_MARKER_COLUMN: &str = "idempotency_key";

pub(super) const MIGRATE_V14_TO_V15: &str = r#"
ALTER TABLE output RENAME TO output_v1_unused;
CREATE TABLE output (
    id              TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    workspace_uuid  TEXT,
    thread_id       TEXT NOT NULL,
    turn_id         TEXT NOT NULL DEFAULT '',
    stream_id       TEXT,
    tool_call_id    TEXT,
    file_name       TEXT NOT NULL,
    stored_path     TEXT NOT NULL,
    file_size       INTEGER NOT NULL,
    mime_type       TEXT NOT NULL DEFAULT '',
    title           TEXT NOT NULL DEFAULT '',
    description     TEXT NOT NULL DEFAULT '',
    source          TEXT NOT NULL,
    "primary"       INTEGER NOT NULL DEFAULT 1,
    created_at      INTEGER NOT NULL
);
INSERT INTO output (
    id, idempotency_key, workspace_uuid, thread_id, file_name, stored_path, file_size,
    source, "primary", created_at
)
SELECT
    id, 'legacy-db:' || id, workspace_uuid, thread_id, rel_path, rel_path, 0,
    'import', 1,
    CASE
        WHEN instr(created_at, '-') > 0 THEN COALESCE(unixepoch(created_at), 0)
        ELSE CAST(created_at AS INTEGER)
    END
FROM output_v1_unused;
DROP TABLE output_v1_unused;
CREATE INDEX idx_output_created_cursor ON output(created_at DESC, id DESC);
CREATE INDEX idx_output_thread_created ON output(thread_id, created_at ASC, id ASC);
CREATE INDEX idx_output_workspace_created ON output(workspace_uuid, created_at DESC, id DESC);
"#;

const ENSURE_OUTPUT_TABLE_V19: &str = r#"
CREATE TABLE IF NOT EXISTS output (
    id              TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    workspace_uuid  TEXT,
    thread_id       TEXT NOT NULL,
    turn_id         TEXT NOT NULL DEFAULT '',
    stream_id       TEXT,
    tool_call_id    TEXT,
    file_name       TEXT NOT NULL,
    stored_path     TEXT NOT NULL,
    file_size       INTEGER NOT NULL,
    mime_type       TEXT NOT NULL DEFAULT '',
    title           TEXT NOT NULL DEFAULT '',
    description     TEXT NOT NULL DEFAULT '',
    source          TEXT NOT NULL,
    "primary"       INTEGER NOT NULL DEFAULT 1,
    created_at      INTEGER NOT NULL
);
"#;

/// v15 新表的三个索引（幂等）；自愈路径与 v19 共用。
const ENSURE_OUTPUT_INDEXES_V15: &str = "
CREATE INDEX IF NOT EXISTS idx_output_created_cursor
    ON output(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_output_thread_created
    ON output(thread_id, created_at ASC, id ASC);
CREATE INDEX IF NOT EXISTS idx_output_workspace_created
    ON output(workspace_uuid, created_at DESC, id DESC);
";

/// 自愈 ③：把残表里的旧行按 [`MIGRATE_V14_TO_V15`] 同一口径并入已建好的新表；主键 /
/// 幂等键都由旧 `id` 派生，撞上的只可能是同一旧行上次已拷过去的副本，故 IGNORE。
const MERGE_STAGING_INTO_OUTPUT_V15: &str = r#"
INSERT OR IGNORE INTO output (
    id, idempotency_key, workspace_uuid, thread_id, file_name, stored_path, file_size,
    source, "primary", created_at
)
SELECT
    id, 'legacy-db:' || id, workspace_uuid, thread_id, rel_path, rel_path, 0,
    'import', 1,
    CASE
        WHEN instr(created_at, '-') > 0 THEN COALESCE(unixepoch(created_at), 0)
        ELSE CAST(created_at AS INTEGER)
    END
FROM output_v1_unused;
"#;

/// 自愈之后 `output` 的状态：决定还要不要跑原始重建 SQL。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OutputShape {
    /// 旧表形状（含没有残表的正常 v14 库）：走 [`MIGRATE_V14_TO_V15`]。
    Legacy,
    /// 已是 v15 新表：只补索引。
    Rebuilt,
}

pub(super) fn migrate_v14_to_v15(conn: &Connection) -> rusqlite::Result<()> {
    match heal_interrupted_v15(conn)? {
        OutputShape::Legacy => conn.execute_batch(MIGRATE_V14_TO_V15)?,
        OutputShape::Rebuilt => conn.execute_batch(ENSURE_OUTPUT_INDEXES_V15)?,
    }
    write_schema_version(conn, OUTPUT_SCHEMA_VERSION_V15)
}

/// 0.4.4 及更早的 v14→v15 不在事务里：RENAME 之后、DROP 之前被打断会留下
/// `output_v1_unused`，之后每次重跑 RENAME 都报 "already another table"。这里先把库收敛回
/// 可迁移的形状，任何分支都不删有数据的表（与后续迁移同在一个事务里，失败即回滚）：
///
/// - 没有残表：按 `output` 现有形状决定。0.4.4 在 DROP 残表之后、写版本号之前被打断时
///   `output` 已是 v15 新表（索引可能没建全），再跑 RENAME…SELECT rel_path 只会失败回滚。
/// - ④ 残表为空：直接 DROP；`output` 缺失则按 v15 形状新建。
/// - ① 只有残表、没有 `output`：RENAME 回 `output`，按改名后的形状继续。
/// - ② 残表有数据、`output` 为空表：DROP 空的 `output`，再 RENAME 回去，按形状继续。
///   残表本身可能已是 v15 新表：0.4.4 跑完整批却没写上版本号，下次启动重跑 RENAME 把新表
///   改名成残表后失败（形态 B），RENAME 回去后只需补索引。
/// - ③ 两张表都有数据：`output` 须已是 v15 形状、残表须是旧表形状，残表行 INSERT OR IGNORE
///   并入；确认残表每一行都已在新表里才 DROP 残表，否则报错回滚、两张表原样保留。
fn heal_interrupted_v15(conn: &Connection) -> rusqlite::Result<OutputShape> {
    let output_exists = table_exists(conn, TABLE_OUTPUT)?;
    if !table_exists(conn, TABLE_OUTPUT_V15_STAGING)? {
        if output_exists {
            return current_output_shape(conn);
        }
        return Ok(OutputShape::Legacy);
    }
    if !table_has_rows(conn, TABLE_OUTPUT_V15_STAGING)? {
        conn.execute_batch(&format!("DROP TABLE {TABLE_OUTPUT_V15_STAGING};"))?;
        if !output_exists {
            conn.execute_batch(ENSURE_OUTPUT_TABLE_V19)?;
            return Ok(OutputShape::Rebuilt);
        }
        return current_output_shape(conn);
    }
    if output_exists && table_has_rows(conn, TABLE_OUTPUT)? {
        return merge_staging_into_rebuilt_output(conn);
    }
    if output_exists {
        conn.execute_batch(&format!("DROP TABLE {TABLE_OUTPUT};"))?;
    }
    conn.execute_batch(&format!(
        "ALTER TABLE {TABLE_OUTPUT_V15_STAGING} RENAME TO {TABLE_OUTPUT};"
    ))?;
    current_output_shape(conn)
}

fn merge_staging_into_rebuilt_output(conn: &Connection) -> rusqlite::Result<OutputShape> {
    if table_shape(conn, TABLE_OUTPUT_V15_STAGING)? == OutputShape::Rebuilt {
        return Err(heal_refused(
            "staging table is already the v15 shape while output also holds rows",
        ));
    }
    if current_output_shape(conn)? != OutputShape::Rebuilt {
        return Err(heal_refused(
            "both output tables hold rows but output is not the v15 shape",
        ));
    }
    conn.execute_batch(MERGE_STAGING_INTO_OUTPUT_V15)?;
    let missing: i64 = conn.query_row(
        &format!(
            "SELECT COUNT(*) FROM {TABLE_OUTPUT_V15_STAGING} AS staged
             WHERE NOT EXISTS (SELECT 1 FROM {TABLE_OUTPUT} AS kept WHERE kept.id = staged.id)"
        ),
        [],
        |row| row.get(0),
    )?;
    if missing > 0 {
        return Err(heal_refused(&format!(
            "{missing} staged legacy output rows could not be merged"
        )));
    }
    conn.execute_batch(&format!("DROP TABLE {TABLE_OUTPUT_V15_STAGING};"))?;
    Ok(OutputShape::Rebuilt)
}

fn current_output_shape(conn: &Connection) -> rusqlite::Result<OutputShape> {
    table_shape(conn, TABLE_OUTPUT)
}

/// 按 v15 标志列判断 `table`（`output` 或残表）是旧表形状还是 v15 新表。
fn table_shape(conn: &Connection, table: &str) -> rusqlite::Result<OutputShape> {
    let rebuilt: bool = conn.query_row(
        "SELECT COUNT(*) > 0 FROM pragma_table_info(?1) WHERE name = ?2",
        [table, OUTPUT_V15_MARKER_COLUMN],
        |row| row.get(0),
    )?;
    Ok(if rebuilt {
        OutputShape::Rebuilt
    } else {
        OutputShape::Legacy
    })
}

fn table_exists(conn: &Connection, table: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = ?1",
        [table],
        |row| row.get(0),
    )
}

fn table_has_rows(conn: &Connection, table: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        &format!("SELECT EXISTS (SELECT 1 FROM {table})"),
        [],
        |row| row.get(0),
    )
}

/// 自愈无法在不丢行的前提下完成：报错让整步回滚，两张表原样保留待人工处理。
fn heal_refused(detail: &str) -> rusqlite::Error {
    rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
        Some(format!(
            "v15 output repair refused ({TABLE_OUTPUT_V15_STAGING} kept): {detail}"
        )),
    )
}

/// 测试用：按 0.4.4 的非事务实现只执行 [`MIGRATE_V14_TO_V15`] 的前 `statements` 条语句，
/// 模拟在第 `statements` 条之后被打断的库。
#[cfg(test)]
pub(super) fn interrupt_v14_to_v15_after(conn: &Connection, statements: usize) {
    super::migration::execute_statement_prefix(conn, MIGRATE_V14_TO_V15, statements).unwrap();
}

/// 修复早期 v15 开发构建留下的漂移表：版本号已推进到 18，但 `output`
/// 缺少后续查询和登记必需的 `workspace_uuid`，导致两条路径都报
/// `no such column: workspace_uuid`。
///
/// 新建库及正常 v14→v15 库已经有该列，因此必须先探测后再补，保证迁移
/// 对两种库形状都安全。
pub(super) fn migrate_v18_to_v19(conn: &Connection) -> rusqlite::Result<()> {
    // 同时收敛极少数版本号存在、业务表却缺失的异常库，避免修复迁移本身失败。
    conn.execute_batch(ENSURE_OUTPUT_TABLE_V19)?;
    let has_workspace_uuid: bool = conn.query_row(
        "SELECT COUNT(*) > 0 FROM pragma_table_info('output') WHERE name = 'workspace_uuid'",
        [],
        |row| row.get(0),
    )?;
    if !has_workspace_uuid {
        conn.execute("ALTER TABLE output ADD COLUMN workspace_uuid TEXT", [])?;
    }
    conn.execute_batch(ENSURE_OUTPUT_INDEXES_V15)?;
    write_schema_version(conn, OUTPUT_SCHEMA_VERSION_V19)
}
