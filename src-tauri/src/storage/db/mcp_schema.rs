//! 本地 MCP 的 6 张表（v60 起；设计 `docs/mode/本地MCP接入-完整设计.md` §7.2、§14.3）。
//!
//! 只负责建表与列契约；读写在 `crate::mcp::{config, trust, snapshot, rules, audit, policy}`。

use rusqlite::{Connection, Transaction, TransactionBehavior};

use super::migration::write_schema_version;

pub const TABLE_MCP_SERVER: &str = "mcp_server";
pub const TABLE_MCP_TRUST: &str = "mcp_trust";
pub const TABLE_MCP_TOOL_SNAPSHOT: &str = "mcp_tool_snapshot";
pub const TABLE_MCP_APPROVAL_RULE: &str = "mcp_approval_rule";
pub const TABLE_MCP_AUDIT: &str = "mcp_audit";
pub const TABLE_MCP_POLICY_CACHE: &str = "mcp_policy_cache";

pub const INDEX_MCP_SERVER_SCOPE_NAME: &str = "idx_mcp_server_scope_name";
pub const INDEX_MCP_APPROVAL_RULE_SERVER: &str = "idx_mcp_approval_rule_server";
pub const INDEX_MCP_AUDIT_SERVER_TIME: &str = "idx_mcp_audit_server_time";

/// 以下列清单与 `CREATE_MCP_TABLES` 同步维护；`user_schema_contract` 用它校验已迁移库。
pub const MCP_SERVER_COLUMNS: &[&str] = &[
    "id",
    "name",
    "scope",
    "project_id",
    "transport",
    "enabled",
    "source",
    "config_json",
    "launch_fingerprint",
    "protocol_hint",
    "server_info_json",
    "created_at_ms",
    "updated_at_ms",
];
pub const MCP_TRUST_COLUMNS: &[&str] = &["server_id", "fingerprint", "project_id", "trusted_at_ms"];
pub const MCP_TOOL_SNAPSHOT_COLUMNS: &[&str] = &[
    "server_id",
    "tool_name",
    "current_json",
    "current_hash",
    "accepted_json",
    "accepted_hash",
    "first_seen_ms",
    "updated_at_ms",
    "removed_at_ms",
];
pub const MCP_APPROVAL_RULE_COLUMNS: &[&str] = &[
    "id",
    "server_id",
    "project_id",
    "pattern",
    "tool_name",
    "kind",
    "paused",
    "created_at_ms",
];
pub const MCP_AUDIT_COLUMNS: &[&str] = &[
    "id",
    "at_ms",
    "server_id",
    "tool",
    "thread_id",
    "call_id",
    "args_sha256",
    "args_bytes",
    "result_bytes",
    "duration_ms",
    "approval",
    "approval_source",
    "error_code",
];
pub const MCP_POLICY_CACHE_COLUMNS: &[&str] = &["id", "policy_json", "signature", "fetched_at_ms"];

const CREATE_MCP_TABLES: &str = r"
CREATE TABLE IF NOT EXISTS mcp_server (
    id                 TEXT PRIMARY KEY,
    name               TEXT NOT NULL,
    scope              TEXT NOT NULL,
    project_id         TEXT,
    transport          TEXT NOT NULL,
    enabled            INTEGER NOT NULL DEFAULT 0,
    source             TEXT NOT NULL,
    config_json        TEXT NOT NULL,
    launch_fingerprint TEXT,
    protocol_hint      TEXT,
    server_info_json   TEXT,
    created_at_ms      INTEGER NOT NULL,
    updated_at_ms      INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_mcp_server_scope_name
    ON mcp_server (scope, COALESCE(project_id, ''), name);
CREATE TABLE IF NOT EXISTS mcp_trust (
    server_id     TEXT PRIMARY KEY,
    fingerprint   TEXT NOT NULL,
    project_id    TEXT,
    trusted_at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mcp_tool_snapshot (
    server_id     TEXT NOT NULL,
    tool_name     TEXT NOT NULL,
    current_json  TEXT NOT NULL,
    current_hash  TEXT NOT NULL,
    accepted_json TEXT,
    accepted_hash TEXT,
    first_seen_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    removed_at_ms INTEGER,
    PRIMARY KEY (server_id, tool_name)
);
CREATE TABLE IF NOT EXISTS mcp_approval_rule (
    id            TEXT PRIMARY KEY,
    server_id     TEXT NOT NULL,
    project_id    TEXT,
    pattern       TEXT NOT NULL,
    tool_name     TEXT,
    kind          TEXT NOT NULL,
    paused        INTEGER NOT NULL DEFAULT 0,
    created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mcp_approval_rule_server
    ON mcp_approval_rule (server_id, pattern);
CREATE TABLE IF NOT EXISTS mcp_audit (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    at_ms           INTEGER NOT NULL,
    server_id       TEXT NOT NULL,
    tool            TEXT NOT NULL,
    thread_id       TEXT,
    call_id         TEXT,
    args_sha256     TEXT NOT NULL,
    args_bytes      INTEGER NOT NULL,
    result_bytes    INTEGER NOT NULL,
    duration_ms     INTEGER NOT NULL,
    approval        TEXT NOT NULL,
    approval_source TEXT NOT NULL,
    error_code      TEXT
);
CREATE INDEX IF NOT EXISTS idx_mcp_audit_server_time
    ON mcp_audit (server_id, at_ms);
CREATE TABLE IF NOT EXISTS mcp_policy_cache (
    id            TEXT PRIMARY KEY,
    policy_json   TEXT NOT NULL,
    signature     TEXT,
    fetched_at_ms INTEGER NOT NULL
);
";

/// v60：只建表与索引，老数据无需迁移。
pub(super) fn migrate_v59_to_v60(conn: &Connection) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    tx.execute_batch(CREATE_MCP_TABLES)?;
    write_schema_version(&tx, 60)?;
    tx.commit()
}

/// 测试与内存库用：直接建表，不动版本号。
#[cfg(test)]
pub(crate) fn create_for_tests(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(CREATE_MCP_TABLES)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::db::migration::read_schema_version;

    fn legacy_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO app_meta (key, value) VALUES ('schema_version', '59');",
        )
        .unwrap();
        conn
    }

    fn has_column(conn: &Connection, table: &str, column: &str) -> bool {
        conn.query_row(
            "SELECT COUNT(*) > 0 FROM pragma_table_info(?1) WHERE name = ?2",
            [table, column],
            |row| row.get(0),
        )
        .unwrap()
    }

    #[test]
    fn migration_creates_all_tables_and_is_idempotent() {
        let conn = legacy_db();
        migrate_v59_to_v60(&conn).unwrap();
        migrate_v59_to_v60(&conn).unwrap();
        assert_eq!(read_schema_version(&conn).unwrap(), 60);
        for (table, columns) in [
            (TABLE_MCP_SERVER, MCP_SERVER_COLUMNS),
            (TABLE_MCP_TRUST, MCP_TRUST_COLUMNS),
            (TABLE_MCP_TOOL_SNAPSHOT, MCP_TOOL_SNAPSHOT_COLUMNS),
            (TABLE_MCP_APPROVAL_RULE, MCP_APPROVAL_RULE_COLUMNS),
            (TABLE_MCP_AUDIT, MCP_AUDIT_COLUMNS),
            (TABLE_MCP_POLICY_CACHE, MCP_POLICY_CACHE_COLUMNS),
        ] {
            for column in columns {
                assert!(has_column(&conn, table, column), "{table}.{column}");
            }
        }
    }

    #[test]
    fn server_name_is_unique_per_scope_and_project() {
        let conn = legacy_db();
        migrate_v59_to_v60(&conn).unwrap();
        let insert = |id: &str, project: Option<&str>| {
            conn.execute(
                "INSERT INTO mcp_server (id, name, scope, project_id, transport, source,
                     config_json, created_at_ms, updated_at_ms)
                 VALUES (?1, 'dup', 'account', ?2, 'stdio', 'manual', '{}', 0, 0)",
                rusqlite::params![id, project],
            )
        };
        insert("a", None).unwrap();
        assert!(insert("b", None).is_err());
        insert("c", Some("p1")).unwrap();
    }
}
