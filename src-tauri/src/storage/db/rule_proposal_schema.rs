//! v29-v30：项目规则提案、嵌套目标绑定与无正文审计。

use super::migration::write_schema_version;
use rusqlite::Connection;

pub const TABLE_RULE_PROPOSAL: &str = "rule_proposal";
pub const TABLE_RULE_PROPOSAL_AUDIT: &str = "rule_proposal_audit";
pub const TABLE_RULE_PROPOSAL_RECEIPT: &str = "rule_proposal_receipt";
pub const TABLE_RULE_PROPOSAL_APPROVAL_GRANT: &str = "rule_proposal_approval_grant";

const CREATE_APPROVAL_GRANT_TABLE: &str = r"
CREATE TABLE IF NOT EXISTS rule_proposal_approval_grant (
    approval_id    TEXT PRIMARY KEY,
    approved       INTEGER NOT NULL,
    issued_at_ms   INTEGER NOT NULL,
    expires_at_ms  INTEGER NOT NULL,
    consumed_at_ms INTEGER
);
";

const MIGRATE_V28_TO_V29: &str = r"
CREATE TABLE rule_proposal (
    id              TEXT PRIMARY KEY,
    workspace_uuid  TEXT NOT NULL,
    thread_id       TEXT NOT NULL,
    tool_call_id    TEXT NOT NULL,
    target_path     TEXT NOT NULL,
    before_content  TEXT NOT NULL,
    after_content   TEXT NOT NULL,
    before_hash     TEXT NOT NULL,
    after_hash      TEXT NOT NULL,
    unified_diff    TEXT NOT NULL,
    before_exists   INTEGER NOT NULL,
    tracked         INTEGER NOT NULL,
    status          TEXT NOT NULL,
    created_at_ms   INTEGER NOT NULL,
    expires_at_ms   INTEGER NOT NULL,
    decided_at_ms   INTEGER,
    applied_at_ms   INTEGER,
    reverted_at_ms  INTEGER
);
CREATE INDEX idx_rule_proposal_thread_created
ON rule_proposal(thread_id, created_at_ms DESC);
CREATE TABLE rule_proposal_receipt (
    receipt_id      TEXT PRIMARY KEY,
    proposal_id     TEXT NOT NULL,
    before_hash     TEXT NOT NULL,
    after_hash      TEXT NOT NULL,
    thread_id       TEXT NOT NULL,
    tool_call_id    TEXT NOT NULL,
    decision        TEXT NOT NULL,
    issued_at_ms    INTEGER NOT NULL,
    expires_at_ms   INTEGER NOT NULL,
    consumed_at_ms  INTEGER,
    FOREIGN KEY (proposal_id) REFERENCES rule_proposal(id) ON DELETE CASCADE
);
CREATE TABLE rule_proposal_audit (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    proposal_id     TEXT NOT NULL,
    event           TEXT NOT NULL,
    result          TEXT NOT NULL,
    before_hash     TEXT NOT NULL,
    after_hash      TEXT NOT NULL,
    thread_id       TEXT NOT NULL,
    tool_call_id    TEXT NOT NULL,
    receipt_id      TEXT,
    occurred_at_ms  INTEGER NOT NULL,
    tracked         INTEGER NOT NULL,
    FOREIGN KEY (proposal_id) REFERENCES rule_proposal(id) ON DELETE CASCADE
);
CREATE INDEX idx_rule_proposal_audit_proposal
ON rule_proposal_audit(proposal_id, occurred_at_ms);
";

/// v29 必须以一个 SQLite 事务发布，表、索引与版本号不可部分可见。
pub fn migrate_v28_to_v29(conn: &Connection) -> rusqlite::Result<()> {
    let transaction = conn.unchecked_transaction()?;
    transaction.execute_batch(MIGRATE_V28_TO_V29)?;
    transaction.execute_batch(CREATE_APPROVAL_GRANT_TABLE)?;
    write_schema_version(&transaction, 29)?;
    transaction.commit()
}

/// 修复曾被错误推进 schema 版本、但未创建一次性审批授权表的旧用户库。
///
/// 该表只保存短期授权状态且没有外键依赖，使用 `CREATE TABLE IF NOT EXISTS`
/// 可以在不删除或改写任何用户数据的前提下安全补齐。
pub fn repair_approval_grant_table(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(CREATE_APPROVAL_GRANT_TABLE)
}

const MIGRATE_V29_TO_V30: &str = r"
ALTER TABLE rule_proposal ADD COLUMN binding_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE rule_proposal ADD COLUMN member_id TEXT NOT NULL DEFAULT '';
ALTER TABLE rule_proposal ADD COLUMN member_name TEXT NOT NULL DEFAULT 'primary';
ALTER TABLE rule_proposal ADD COLUMN source_layer TEXT NOT NULL DEFAULT 'workspace';
ALTER TABLE rule_proposal ADD COLUMN scope_root TEXT NOT NULL DEFAULT '';
ALTER TABLE rule_proposal ADD COLUMN target_kind TEXT NOT NULL DEFAULT 'agents';
ALTER TABLE rule_proposal ADD COLUMN target_backend TEXT NOT NULL DEFAULT 'local';
ALTER TABLE rule_proposal ADD COLUMN proposal_revision TEXT NOT NULL DEFAULT '';
ALTER TABLE rule_proposal ADD COLUMN chain_revision TEXT NOT NULL DEFAULT '';

ALTER TABLE rule_proposal_receipt ADD COLUMN workspace_uuid TEXT NOT NULL DEFAULT '';
ALTER TABLE rule_proposal_receipt ADD COLUMN member_id TEXT NOT NULL DEFAULT '';
ALTER TABLE rule_proposal_receipt ADD COLUMN target_path TEXT NOT NULL DEFAULT '';
ALTER TABLE rule_proposal_receipt ADD COLUMN proposal_revision TEXT NOT NULL DEFAULT '';
ALTER TABLE rule_proposal_receipt ADD COLUMN chain_revision TEXT NOT NULL DEFAULT '';

ALTER TABLE rule_proposal_audit ADD COLUMN member_id TEXT NOT NULL DEFAULT '';
ALTER TABLE rule_proposal_audit ADD COLUMN target_path TEXT NOT NULL DEFAULT '';
ALTER TABLE rule_proposal_audit ADD COLUMN scope_root TEXT NOT NULL DEFAULT '';
ALTER TABLE rule_proposal_audit ADD COLUMN proposal_revision TEXT NOT NULL DEFAULT '';
CREATE INDEX idx_rule_proposal_member_target_created
ON rule_proposal(workspace_uuid, member_id, target_path, created_at_ms DESC);
";

pub fn migrate_v29_to_v30(conn: &Connection) -> rusqlite::Result<()> {
    let transaction = conn.unchecked_transaction()?;
    transaction.execute_batch(MIGRATE_V29_TO_V30)?;
    write_schema_version(&transaction, 30)?;
    transaction.commit()
}

/// 修复开发期曾提前写入 v30 版本号、但只落下部分 A3 列的数据库。
///
/// v30 的 DDL 在开发过程中扩展过；已经被旧 debug 构建打开的数据库不会再次执行
/// v29 -> v30，因此这里必须按真实列存在性幂等补齐，而不能重复整段 ALTER TABLE。
pub fn migrate_v30_to_v31(conn: &Connection) -> rusqlite::Result<()> {
    let transaction = conn.unchecked_transaction()?;
    repair_rule_proposal_columns(&transaction)?;
    write_schema_version(&transaction, 31)?;
    transaction.commit()
}

pub(super) fn repair_rule_proposal_columns(conn: &Connection) -> rusqlite::Result<()> {
    for (table, column, definition) in [
        (
            TABLE_RULE_PROPOSAL,
            "binding_version",
            "binding_version INTEGER NOT NULL DEFAULT 1",
        ),
        (
            TABLE_RULE_PROPOSAL,
            "member_id",
            "member_id TEXT NOT NULL DEFAULT ''",
        ),
        (
            TABLE_RULE_PROPOSAL,
            "member_name",
            "member_name TEXT NOT NULL DEFAULT 'primary'",
        ),
        (
            TABLE_RULE_PROPOSAL,
            "source_layer",
            "source_layer TEXT NOT NULL DEFAULT 'workspace'",
        ),
        (
            TABLE_RULE_PROPOSAL,
            "scope_root",
            "scope_root TEXT NOT NULL DEFAULT ''",
        ),
        (
            TABLE_RULE_PROPOSAL,
            "target_kind",
            "target_kind TEXT NOT NULL DEFAULT 'agents'",
        ),
        (
            TABLE_RULE_PROPOSAL,
            "target_backend",
            "target_backend TEXT NOT NULL DEFAULT 'local'",
        ),
        (
            TABLE_RULE_PROPOSAL,
            "proposal_revision",
            "proposal_revision TEXT NOT NULL DEFAULT ''",
        ),
        (
            TABLE_RULE_PROPOSAL,
            "chain_revision",
            "chain_revision TEXT NOT NULL DEFAULT ''",
        ),
        (
            TABLE_RULE_PROPOSAL_RECEIPT,
            "workspace_uuid",
            "workspace_uuid TEXT NOT NULL DEFAULT ''",
        ),
        (
            TABLE_RULE_PROPOSAL_RECEIPT,
            "member_id",
            "member_id TEXT NOT NULL DEFAULT ''",
        ),
        (
            TABLE_RULE_PROPOSAL_RECEIPT,
            "target_path",
            "target_path TEXT NOT NULL DEFAULT ''",
        ),
        (
            TABLE_RULE_PROPOSAL_RECEIPT,
            "proposal_revision",
            "proposal_revision TEXT NOT NULL DEFAULT ''",
        ),
        (
            TABLE_RULE_PROPOSAL_RECEIPT,
            "chain_revision",
            "chain_revision TEXT NOT NULL DEFAULT ''",
        ),
        (
            TABLE_RULE_PROPOSAL_AUDIT,
            "member_id",
            "member_id TEXT NOT NULL DEFAULT ''",
        ),
        (
            TABLE_RULE_PROPOSAL_AUDIT,
            "target_path",
            "target_path TEXT NOT NULL DEFAULT ''",
        ),
        (
            TABLE_RULE_PROPOSAL_AUDIT,
            "scope_root",
            "scope_root TEXT NOT NULL DEFAULT ''",
        ),
        (
            TABLE_RULE_PROPOSAL_AUDIT,
            "proposal_revision",
            "proposal_revision TEXT NOT NULL DEFAULT ''",
        ),
    ] {
        ensure_column(conn, table, column, definition)?;
    }
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_rule_proposal_member_target_created
         ON rule_proposal(workspace_uuid, member_id, target_path, created_at_ms DESC);",
    )
}

fn ensure_column(
    conn: &Connection,
    table: &str,
    column: &str,
    definition: &str,
) -> rusqlite::Result<()> {
    let exists: bool = conn.query_row(
        "SELECT COUNT(*) > 0 FROM pragma_table_info(?1) WHERE name=?2",
        rusqlite::params![table, column],
        |row| row.get(0),
    )?;
    if !exists {
        conn.execute(&format!("ALTER TABLE {table} ADD COLUMN {definition}"), [])?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::db::migration::{
        open_and_migrate, read_schema_version, write_schema_version,
    };
    use tempfile::tempdir;

    #[test]
    fn v29_forward_migration_creates_all_rule_proposal_tables() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO app_meta VALUES ('schema_version', '28');",
        )
        .unwrap();
        migrate_v28_to_v29(&conn).unwrap();
        assert_eq!(read_schema_version(&conn).unwrap(), 29);
        for table in [
            TABLE_RULE_PROPOSAL,
            TABLE_RULE_PROPOSAL_AUDIT,
            TABLE_RULE_PROPOSAL_RECEIPT,
            TABLE_RULE_PROPOSAL_APPROVAL_GRANT,
        ] {
            let exists: bool = conn
                .query_row(
                    "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type='table' AND name=?1",
                    [table],
                    |row| row.get(0),
                )
                .unwrap();
            assert!(exists, "missing {table}");
        }
        let mut columns = conn
            .prepare("SELECT name FROM pragma_table_info('rule_proposal_audit')")
            .unwrap();
        let names = columns
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        for forbidden in ["before_content", "after_content", "unified_diff", "token"] {
            assert!(!names.iter().any(|name| name == forbidden));
        }
        let mut grant_columns = conn
            .prepare("SELECT name FROM pragma_table_info('rule_proposal_approval_grant')")
            .unwrap();
        let grant_names = grant_columns
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(
            grant_names,
            [
                "approval_id",
                "approved",
                "issued_at_ms",
                "expires_at_ms",
                "consumed_at_ms"
            ]
        );
    }

    #[test]
    fn migration_is_atomic_when_schema_conflicts() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO app_meta VALUES ('schema_version', '28');
             CREATE TABLE rule_proposal (conflict TEXT);",
        )
        .unwrap();

        assert!(migrate_v28_to_v29(&conn).is_err());
        assert_eq!(read_schema_version(&conn).unwrap(), 28);
        let audit_exists: bool = conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM sqlite_master
                 WHERE type='table' AND name='rule_proposal_audit'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!audit_exists);
    }

    #[test]
    fn v31_rejects_higher_version_database() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("future.db");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);")
            .unwrap();
        write_schema_version(&conn, 32).unwrap();
        drop(conn);
        let error = open_and_migrate(&path, 31, |_, _| Ok(())).unwrap_err();
        assert!(error
            .to_string()
            .contains("newer than supported version 31"));
    }

    #[test]
    fn v30_adds_nested_target_bindings_without_rule_content_in_audit() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO app_meta VALUES ('schema_version', '28');",
        )
        .unwrap();
        migrate_v28_to_v29(&conn).unwrap();
        migrate_v29_to_v30(&conn).unwrap();
        assert_eq!(read_schema_version(&conn).unwrap(), 30);
        let proposal_columns = table_columns(&conn, TABLE_RULE_PROPOSAL);
        for expected in [
            "binding_version",
            "member_id",
            "scope_root",
            "target_kind",
            "target_backend",
            "proposal_revision",
            "chain_revision",
        ] {
            assert!(proposal_columns.iter().any(|name| name == expected));
        }
        let audit_columns = table_columns(&conn, TABLE_RULE_PROPOSAL_AUDIT);
        for forbidden in ["before_content", "after_content", "unified_diff", "token"] {
            assert!(!audit_columns.iter().any(|name| name == forbidden));
        }
    }

    #[test]
    fn v31_repairs_partial_v30_receipt_and_accepts_chain_revision() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO app_meta VALUES ('schema_version', '28');",
        )
        .unwrap();
        migrate_v28_to_v29(&conn).unwrap();
        let partial_v30 = MIGRATE_V29_TO_V30.replace(
            "ALTER TABLE rule_proposal_receipt ADD COLUMN chain_revision TEXT NOT NULL DEFAULT '';\n",
            "",
        );
        conn.execute_batch(&partial_v30).unwrap();
        write_schema_version(&conn, 30).unwrap();
        assert!(!table_columns(&conn, TABLE_RULE_PROPOSAL_RECEIPT)
            .iter()
            .any(|name| name == "chain_revision"));

        migrate_v30_to_v31(&conn).unwrap();

        assert_eq!(read_schema_version(&conn).unwrap(), 31);
        assert!(table_columns(&conn, TABLE_RULE_PROPOSAL_RECEIPT)
            .iter()
            .any(|name| name == "chain_revision"));
        conn.execute(
            "INSERT INTO rule_proposal (
                id,workspace_uuid,thread_id,tool_call_id,target_path,before_content,
                after_content,before_hash,after_hash,unified_diff,before_exists,tracked,
                status,created_at_ms,expires_at_ms
             ) VALUES (
                'proposal','workspace','thread','call','AGENTS.md','','rule',
                'before','after','diff',0,0,'approved',1,2
             )",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO rule_proposal_receipt (
                receipt_id,proposal_id,workspace_uuid,member_id,target_path,proposal_revision,
                chain_revision,before_hash,after_hash,thread_id,tool_call_id,decision,
                issued_at_ms,expires_at_ms,consumed_at_ms
             ) VALUES (
                'receipt','proposal','workspace','member','AGENTS.md','proposal-revision',
                'chain-revision','before','after','thread','call','apply',1,2,NULL
             )",
            [],
        )
        .unwrap();
    }

    #[test]
    fn v31_is_noop_for_complete_v30_schema() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO app_meta VALUES ('schema_version', '28');",
        )
        .unwrap();
        migrate_v28_to_v29(&conn).unwrap();
        migrate_v29_to_v30(&conn).unwrap();

        migrate_v30_to_v31(&conn).unwrap();

        assert_eq!(read_schema_version(&conn).unwrap(), 31);
    }

    fn table_columns(conn: &Connection, table: &str) -> Vec<String> {
        let mut statement = conn
            .prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))
            .unwrap();
        statement
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap()
    }
}
