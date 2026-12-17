//! 长期记忆 v28 schema：软删除、不可变修订与无正文审计。

use super::constants::{
    TABLE_MEMORY_ENTRY, TABLE_MEMORY_ENTRY_AUDIT, TABLE_MEMORY_ENTRY_FTS,
    TABLE_MEMORY_ENTRY_REVISION,
};
use super::migration::write_schema_version;
use rusqlite::Connection;

pub(super) fn migrate_v27_to_v28(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch("BEGIN IMMEDIATE")?;
    let migrated = migrate_v27_to_v28_inner(conn);
    match migrated {
        Ok(()) => match conn.execute_batch("COMMIT") {
            Ok(()) => Ok(()),
            Err(error) => {
                let _ = conn.execute_batch("ROLLBACK");
                Err(error)
            }
        },
        Err(error) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(error)
        }
    }
}

fn migrate_v27_to_v28_inner(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(&format!(
        "
CREATE TABLE IF NOT EXISTS {TABLE_MEMORY_ENTRY} (
    id             TEXT PRIMARY KEY,
    scope          TEXT NOT NULL,
    workspace_uuid TEXT,
    text           TEXT NOT NULL,
    created_at     INTEGER NOT NULL,
    tags_json      TEXT NOT NULL DEFAULT '[]',
    source         TEXT NOT NULL DEFAULT 'user',
    source_ref     TEXT,
    updated_at     INTEGER NOT NULL DEFAULT 0
);
CREATE VIRTUAL TABLE IF NOT EXISTS {TABLE_MEMORY_ENTRY_FTS}
USING fts5(id UNINDEXED, text, tags);

ALTER TABLE {TABLE_MEMORY_ENTRY}
ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE {TABLE_MEMORY_ENTRY}
ADD COLUMN deleted_at INTEGER;

CREATE TABLE IF NOT EXISTS {TABLE_MEMORY_ENTRY_REVISION} (
    entry_id       TEXT NOT NULL,
    revision       INTEGER NOT NULL,
    scope          TEXT NOT NULL,
    workspace_uuid TEXT,
    text           TEXT NOT NULL,
    tags_json      TEXT NOT NULL,
    source         TEXT NOT NULL,
    source_ref     TEXT,
    created_at     INTEGER NOT NULL,
    updated_at     INTEGER NOT NULL,
    deleted_at     INTEGER,
    PRIMARY KEY (entry_id, revision),
    FOREIGN KEY (entry_id) REFERENCES {TABLE_MEMORY_ENTRY}(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_memory_revision_entry_updated
ON {TABLE_MEMORY_ENTRY_REVISION}(entry_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS {TABLE_MEMORY_ENTRY_AUDIT} (
    audit_id       INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_id       TEXT NOT NULL,
    revision       INTEGER NOT NULL,
    action         TEXT NOT NULL CHECK (
        action IN ('migrate', 'append', 'update', 'forget', 'restore', 'import')
    ),
    scope          TEXT NOT NULL,
    workspace_uuid TEXT,
    occurred_at    INTEGER NOT NULL,
    approval_receipt_id TEXT UNIQUE,
    decision_source TEXT,
    parent_thread_id TEXT,
    tool_call_id TEXT,
    FOREIGN KEY (entry_id) REFERENCES {TABLE_MEMORY_ENTRY}(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_memory_audit_entry_occurred
ON {TABLE_MEMORY_ENTRY_AUDIT}(entry_id, occurred_at DESC);
"
    ))?;
    conn.execute_batch(&format!(
        "
INSERT OR IGNORE INTO {TABLE_MEMORY_ENTRY_REVISION} (
    entry_id, revision, scope, workspace_uuid, text, tags_json, source, source_ref,
    created_at, updated_at, deleted_at
)
SELECT id, revision, scope, workspace_uuid, text, tags_json, source, source_ref,
       created_at, updated_at, deleted_at
FROM {TABLE_MEMORY_ENTRY};

INSERT INTO {TABLE_MEMORY_ENTRY_AUDIT} (
    entry_id, revision, action, scope, workspace_uuid, occurred_at
)
SELECT id, revision, 'migrate', scope, workspace_uuid,
       CASE WHEN updated_at > 0 THEN updated_at ELSE created_at END
FROM {TABLE_MEMORY_ENTRY};

DELETE FROM {TABLE_MEMORY_ENTRY_FTS};
INSERT INTO {TABLE_MEMORY_ENTRY_FTS} (id, text, tags)
SELECT id, text,
       trim(replace(replace(tags_json, '[', ''), ']', ''))
FROM {TABLE_MEMORY_ENTRY}
WHERE deleted_at IS NULL;
"
    ))?;
    write_schema_version(conn, 28)
}

/// 修复开发期已标记为 v28、但缺少后续审批审计列的长期记忆数据库。
///
/// `memory_entry_audit` 最初通过 `CREATE TABLE IF NOT EXISTS` 发布；开发期在同一
/// v28 脚本内加入审批字段后，旧库不会重放建表语句，因此必须在新版本中按实际列补齐。
pub(super) fn migrate_v31_to_v32(conn: &Connection) -> rusqlite::Result<()> {
    let transaction = conn.unchecked_transaction()?;
    repair_memory_columns(&transaction)?;
    write_schema_version(&transaction, 32)?;
    transaction.commit()
}

pub(super) fn repair_memory_columns(conn: &Connection) -> rusqlite::Result<()> {
    for (table, column, definition) in [
        (
            TABLE_MEMORY_ENTRY,
            "revision",
            "revision INTEGER NOT NULL DEFAULT 1",
        ),
        (TABLE_MEMORY_ENTRY, "deleted_at", "deleted_at INTEGER"),
        (
            TABLE_MEMORY_ENTRY_AUDIT,
            "approval_receipt_id",
            "approval_receipt_id TEXT",
        ),
        (
            TABLE_MEMORY_ENTRY_AUDIT,
            "decision_source",
            "decision_source TEXT",
        ),
        (
            TABLE_MEMORY_ENTRY_AUDIT,
            "parent_thread_id",
            "parent_thread_id TEXT",
        ),
        (
            TABLE_MEMORY_ENTRY_AUDIT,
            "tool_call_id",
            "tool_call_id TEXT",
        ),
    ] {
        ensure_column(conn, table, column, definition)?;
    }
    conn.execute_batch(&format!(
        "
CREATE INDEX IF NOT EXISTS idx_memory_revision_entry_updated
ON {TABLE_MEMORY_ENTRY_REVISION}(entry_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_memory_audit_entry_occurred
ON {TABLE_MEMORY_ENTRY_AUDIT}(entry_id, occurred_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_audit_approval_receipt
ON {TABLE_MEMORY_ENTRY_AUDIT}(approval_receipt_id)
WHERE approval_receipt_id IS NOT NULL;
"
    ))
}

pub(super) fn ensure_column(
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
    use crate::storage::db::migration::read_schema_version;

    #[test]
    fn migration_failure_rolls_back_columns_and_version() {
        let conn = Connection::open_in_memory().expect("db");
        conn.execute_batch(
            "
CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO app_meta VALUES ('schema_version', '27');
CREATE TABLE memory_entry (
 id TEXT PRIMARY KEY, scope TEXT NOT NULL, workspace_uuid TEXT, text TEXT NOT NULL,
 created_at INTEGER NOT NULL, tags_json TEXT NOT NULL DEFAULT '[]',
 source TEXT NOT NULL DEFAULT 'user', source_ref TEXT, updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE VIRTUAL TABLE memory_entry_fts USING fts5(id UNINDEXED, text, tags);
CREATE VIEW memory_entry_revision AS SELECT id FROM memory_entry;
",
        )
        .expect("fixture");

        assert!(migrate_v27_to_v28(&conn).is_err());
        assert_eq!(read_schema_version(&conn).unwrap(), 27);
        let revision_column: bool = conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM pragma_table_info('memory_entry') WHERE name='revision'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(
            !revision_column,
            "failed migration must roll back ALTER TABLE"
        );
    }

    #[test]
    fn v32_repairs_partial_memory_audit_and_enforces_receipt_uniqueness() {
        let conn = partial_v31_memory_db();

        migrate_v31_to_v32(&conn).expect("repair");

        assert_eq!(read_schema_version(&conn).unwrap(), 32);
        let audit_columns = table_columns(&conn, TABLE_MEMORY_ENTRY_AUDIT);
        for expected in [
            "approval_receipt_id",
            "decision_source",
            "parent_thread_id",
            "tool_call_id",
        ] {
            assert!(audit_columns.iter().any(|name| name == expected));
        }
        conn.execute(
            "INSERT INTO memory_entry_audit (
                entry_id,revision,action,scope,occurred_at,approval_receipt_id
             ) VALUES ('entry',1,'append','user',1,'receipt')",
            [],
        )
        .unwrap();
        let duplicate = conn.execute(
            "INSERT INTO memory_entry_audit (
                entry_id,revision,action,scope,occurred_at,approval_receipt_id
             ) VALUES ('entry',1,'append','user',2,'receipt')",
            [],
        );
        assert!(duplicate.is_err(), "receipt must remain single-use");
    }

    #[test]
    fn v32_repair_is_idempotent_for_complete_schema() {
        let conn = partial_v31_memory_db();
        migrate_v31_to_v32(&conn).expect("first repair");

        migrate_v31_to_v32(&conn).expect("second repair");

        assert_eq!(read_schema_version(&conn).unwrap(), 32);
    }

    #[test]
    fn v32_repair_rolls_back_when_receipt_uniqueness_is_violated() {
        let conn = partial_v31_memory_db();
        conn.execute(
            "ALTER TABLE memory_entry_audit ADD COLUMN approval_receipt_id TEXT",
            [],
        )
        .unwrap();
        for occurred_at in [1, 2] {
            conn.execute(
                "INSERT INTO memory_entry_audit (
                    entry_id,revision,action,scope,occurred_at,approval_receipt_id
                 ) VALUES ('entry',1,'append','user',?1,'duplicate')",
                [occurred_at],
            )
            .unwrap();
        }

        assert!(migrate_v31_to_v32(&conn).is_err());

        assert_eq!(read_schema_version(&conn).unwrap(), 31);
        assert!(!table_columns(&conn, TABLE_MEMORY_ENTRY_AUDIT)
            .iter()
            .any(|name| name == "decision_source"));
    }

    fn partial_v31_memory_db() -> Connection {
        let conn = Connection::open_in_memory().expect("db");
        conn.execute_batch(
            "
CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO app_meta VALUES ('schema_version', '31');
CREATE TABLE memory_entry (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    workspace_uuid TEXT,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    tags_json TEXT NOT NULL DEFAULT '[]',
    source TEXT NOT NULL DEFAULT 'user',
    source_ref TEXT,
    updated_at INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 1,
    deleted_at INTEGER
);
INSERT INTO memory_entry (
    id,scope,text,created_at,updated_at,revision
) VALUES ('entry','user','text',1,1,1);
CREATE TABLE memory_entry_revision (
    entry_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    scope TEXT NOT NULL,
    workspace_uuid TEXT,
    text TEXT NOT NULL,
    tags_json TEXT NOT NULL,
    source TEXT NOT NULL,
    source_ref TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    PRIMARY KEY (entry_id, revision)
);
CREATE TABLE memory_entry_audit (
    audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    action TEXT NOT NULL,
    scope TEXT NOT NULL,
    workspace_uuid TEXT,
    occurred_at INTEGER NOT NULL
);
",
        )
        .expect("partial v31 fixture");
        conn
    }

    fn table_columns(conn: &Connection, table: &str) -> Vec<String> {
        let mut statement = conn
            .prepare("SELECT name FROM pragma_table_info(?1)")
            .unwrap();
        statement
            .query_map([table], |row| row.get::<_, String>(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap()
    }
}
