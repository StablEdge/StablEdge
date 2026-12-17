//! 0.3.8 Phase A 的治理、任务绑定与 Recall 持久化迁移。

use super::migration::write_schema_version;
use rusqlite::Connection;

pub(super) fn migrate_v22_to_v23(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r"
CREATE TABLE IF NOT EXISTS capability_snapshot (
    id                INTEGER PRIMARY KEY CHECK (id = 1),
    subject_tenant_id TEXT,
    subject_user_id   TEXT NOT NULL,
    revision          TEXT NOT NULL,
    expires_at        INTEGER NOT NULL,
    verified_at       INTEGER NOT NULL,
    payload_json      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS quota_request_ledger (
    request_id        TEXT PRIMARY KEY,
    capability        TEXT NOT NULL,
    snapshot_revision TEXT NOT NULL,
    created_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_quota_request_created
ON quota_request_ledger(created_at);

CREATE TABLE IF NOT EXISTS thread_task_binding (
    thread_id       TEXT PRIMARY KEY,
    task_id         TEXT NOT NULL,
    mode            TEXT NOT NULL CHECK (mode IN ('inspect', 'edit', 'run')),
    context_policy  TEXT NOT NULL CHECK (
        context_policy IN ('summary', 'selected_nodes', 'none')
    ),
    schema_version  INTEGER NOT NULL CHECK (schema_version = 1),
    updated_at      INTEGER NOT NULL,
    FOREIGN KEY (thread_id) REFERENCES thread(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_thread_task_binding_task
ON thread_task_binding(task_id);

CREATE TABLE IF NOT EXISTS memory_entry (
    id             TEXT PRIMARY KEY,
    scope          TEXT NOT NULL,
    workspace_uuid TEXT,
    text           TEXT NOT NULL,
    created_at     INTEGER NOT NULL
);
",
    )?;
    add_column_if_missing(
        conn,
        "memory_entry",
        "tags_json",
        "ALTER TABLE memory_entry ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'",
    )?;
    add_column_if_missing(
        conn,
        "memory_entry",
        "source",
        "ALTER TABLE memory_entry ADD COLUMN source TEXT NOT NULL DEFAULT 'user'",
    )?;
    add_column_if_missing(
        conn,
        "memory_entry",
        "source_ref",
        "ALTER TABLE memory_entry ADD COLUMN source_ref TEXT",
    )?;
    add_column_if_missing(
        conn,
        "memory_entry",
        "updated_at",
        "ALTER TABLE memory_entry ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0",
    )?;
    conn.execute_batch(
        r"
CREATE VIRTUAL TABLE IF NOT EXISTS memory_entry_fts USING fts5(
    id UNINDEXED,
    text,
    tags
);
CREATE VIRTUAL TABLE IF NOT EXISTS conversation_visible_fts USING fts5(
    thread_id UNINDEXED,
    segment_id UNINDEXED,
    workspace_uuid UNINDEXED,
    role UNINDEXED,
    content
);
",
    )?;
    conn.execute(
        "UPDATE memory_entry SET updated_at = created_at WHERE updated_at = 0",
        [],
    )?;
    write_schema_version(conn, 23)
}

fn add_column_if_missing(
    conn: &Connection,
    table: &str,
    column: &str,
    alter_sql: &str,
) -> rusqlite::Result<()> {
    let exists: bool = conn.query_row(
        "SELECT COUNT(*) > 0 FROM pragma_table_info(?1) WHERE name = ?2",
        [table, column],
        |row| row.get(0),
    )?;
    if !exists {
        conn.execute_batch(alter_sql)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phase_a_tables_and_fts_are_created_atomically() {
        let conn = Connection::open_in_memory().expect("memory db");
        conn.execute_batch(
            r"
CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO app_meta (key, value) VALUES ('schema_version', '22');
CREATE TABLE thread (id TEXT PRIMARY KEY);
CREATE TABLE memory_entry (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    workspace_uuid TEXT,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
INSERT INTO memory_entry (id, scope, text, created_at)
VALUES ('memory-1', 'user', 'hello', 42);
",
        )
        .expect("v22 fixture");

        migrate_v22_to_v23(&conn).expect("phase A migration");

        for table in [
            "capability_snapshot",
            "quota_request_ledger",
            "thread_task_binding",
            "memory_entry_fts",
            "conversation_visible_fts",
        ] {
            let exists: bool = conn
                .query_row(
                    "SELECT COUNT(*) > 0 FROM sqlite_master WHERE name = ?1",
                    [table],
                    |row| row.get(0),
                )
                .expect("table lookup");
            assert!(exists, "{table} must exist");
        }
        let updated_at: i64 = conn
            .query_row(
                "SELECT updated_at FROM memory_entry WHERE id = 'memory-1'",
                [],
                |row| row.get(0),
            )
            .expect("memory row");
        assert_eq!(updated_at, 42);
    }
}
