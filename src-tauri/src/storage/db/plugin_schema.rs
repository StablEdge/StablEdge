//! Plugin registry and source-aware knowledge index migrations.

use super::migration::write_schema_version;
use rusqlite::Connection;

const MIGRATE_V12_TO_V13: &str = r"
CREATE TABLE IF NOT EXISTS plugin_registry (
    plugin_id TEXT PRIMARY KEY, version TEXT NOT NULL, source TEXT NOT NULL,
    status TEXT NOT NULL, manifest_json TEXT NOT NULL, package_hash TEXT NOT NULL,
    signature TEXT NOT NULL, permissions_json TEXT NOT NULL DEFAULT '[]',
    installed_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS plugin_source (
    source_id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, display_name TEXT NOT NULL,
    canonical_path TEXT NOT NULL, sync_status TEXT NOT NULL DEFAULT 'idle',
    sync_cursor TEXT, last_error_code TEXT, created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (plugin_id) REFERENCES plugin_registry(plugin_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_plugin_source_plugin ON plugin_source(plugin_id);
CREATE TABLE IF NOT EXISTS plugin_permission (
    plugin_id TEXT NOT NULL, permission TEXT NOT NULL, scope_id TEXT NOT NULL DEFAULT '',
    granted INTEGER NOT NULL, granted_at INTEGER NOT NULL,
    PRIMARY KEY (plugin_id, permission, scope_id),
    FOREIGN KEY (plugin_id) REFERENCES plugin_registry(plugin_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS plugin_sync_job (
    job_id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, source_id TEXT,
    operation TEXT NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
    error_code TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    FOREIGN KEY (plugin_id) REFERENCES plugin_registry(plugin_id) ON DELETE CASCADE
);
";

const MIGRATE_V13_TO_V14: &str = r"
CREATE TABLE IF NOT EXISTS kb_document (
    plugin_id TEXT NOT NULL, source_id TEXT NOT NULL, document_id TEXT NOT NULL,
    relative_path TEXT NOT NULL, title TEXT, content_hash TEXT NOT NULL,
    modified_at INTEGER NOT NULL, PRIMARY KEY (plugin_id, source_id, document_id)
);
CREATE TABLE IF NOT EXISTS kb_chunk (
    chunk_id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, source_id TEXT NOT NULL,
    document_id TEXT NOT NULL, heading TEXT, content TEXT NOT NULL,
    ordinal INTEGER NOT NULL, embedding BLOB
);
CREATE INDEX IF NOT EXISTS idx_kb_chunk_source_document
ON kb_chunk(plugin_id, source_id, document_id, ordinal);
CREATE VIRTUAL TABLE IF NOT EXISTS kb_chunk_fts USING fts5(
    chunk_id UNINDEXED, title, heading, content, tokenize='unicode61'
);
CREATE TABLE IF NOT EXISTS kb_edge (
    plugin_id TEXT NOT NULL, source_id TEXT NOT NULL, source_document_id TEXT NOT NULL,
    target TEXT NOT NULL, relation TEXT NOT NULL,
    PRIMARY KEY (plugin_id, source_id, source_document_id, target, relation)
);
CREATE INDEX IF NOT EXISTS idx_kb_edge_source
ON kb_edge(plugin_id, source_id, source_document_id);
CREATE INDEX IF NOT EXISTS idx_kb_edge_target ON kb_edge(plugin_id, source_id, target);
";

const MIGRATE_V15_TO_V16: &str = r"
CREATE TABLE IF NOT EXISTS plugin_kv (
    plugin_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value_json TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (plugin_id, workspace_id, key),
    FOREIGN KEY (plugin_id) REFERENCES plugin_registry(plugin_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS plugin_agent_request (
    request_id TEXT PRIMARY KEY,
    plugin_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    instance_id TEXT NOT NULL,
    thread_id TEXT,
    stream_id TEXT,
    status TEXT NOT NULL,
    error_code TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (plugin_id) REFERENCES plugin_registry(plugin_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_plugin_agent_request_plugin_created
ON plugin_agent_request(plugin_id, created_at DESC);
";

const MIGRATE_V16_TO_V17: &str = r"
CREATE TABLE IF NOT EXISTS plugin_publisher_key (
    key_id TEXT PRIMARY KEY,
    publisher TEXT NOT NULL,
    public_key_base64 TEXT NOT NULL,
    trust_level TEXT NOT NULL,
    added_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS plugin_worker_grant (
    plugin_id TEXT NOT NULL,
    worker_id TEXT NOT NULL,
    permission TEXT NOT NULL,
    scope_id TEXT NOT NULL DEFAULT '',
    policy TEXT NOT NULL,
    granted INTEGER NOT NULL,
    granted_at INTEGER NOT NULL,
    revoked_at INTEGER,
    PRIMARY KEY (plugin_id, worker_id, permission, scope_id)
);
CREATE TABLE IF NOT EXISTS plugin_worker_resolution (
    plugin_id TEXT NOT NULL,
    plugin_version TEXT NOT NULL,
    worker_id TEXT NOT NULL,
    service_id TEXT NOT NULL,
    service_version TEXT,
    required INTEGER NOT NULL,
    status TEXT NOT NULL,
    resolved_at INTEGER NOT NULL,
    PRIMARY KEY (plugin_id, plugin_version, worker_id, service_id)
);
CREATE TABLE IF NOT EXISTS global_worker_service (
    service_id TEXT NOT NULL,
    version TEXT NOT NULL,
    api_major INTEGER NOT NULL,
    status TEXT NOT NULL,
    package_path TEXT NOT NULL,
    manifest_json TEXT NOT NULL,
    publisher_key_id TEXT,
    installed_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (service_id, version)
);
CREATE TABLE IF NOT EXISTS plugin_worker_runtime (
    plugin_id TEXT NOT NULL,
    plugin_version TEXT NOT NULL,
    worker_id TEXT NOT NULL,
    instance_id TEXT,
    state TEXT NOT NULL,
    crash_count INTEGER NOT NULL DEFAULT 0,
    last_error_code TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (plugin_id, plugin_version, worker_id)
);
CREATE TABLE IF NOT EXISTS plugin_worker_audit (
    audit_id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL,
    plugin_id TEXT NOT NULL,
    plugin_version TEXT,
    worker_id TEXT,
    worker_instance_id TEXT,
    service_id TEXT,
    layer TEXT NOT NULL,
    method TEXT NOT NULL,
    policy TEXT NOT NULL,
    status TEXT NOT NULL,
    error_code TEXT,
    duration_ms INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_plugin_worker_audit_plugin_created
ON plugin_worker_audit(plugin_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_plugin_worker_audit_request
ON plugin_worker_audit(request_id);
";

// blob 只在库里留元数据，字节落在 `{plugindata}/{plugin_id}/blobs/{blob_id}`。
// registry 使用 tombstone 保留生命周期记录；`purge_data=true` 时由 purge_data 模块显式
// 删除 KV/Blob 元数据和 `plugin_data_dir`。数据库与文件系统不在同一事务里，所以读取仍需
// 容忍中断造成的单边残留，并保证重复 purge 幂等。
const MIGRATE_V19_TO_V20: &str = r"
CREATE TABLE IF NOT EXISTS plugin_blob (
    plugin_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    blob_id TEXT NOT NULL,
    media_type TEXT NOT NULL,
    filename TEXT,
    size_bytes INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (plugin_id, blob_id),
    FOREIGN KEY (plugin_id) REFERENCES plugin_registry(plugin_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_plugin_blob_scope
ON plugin_blob(plugin_id, workspace_id, created_at DESC);
";

pub(super) const MIGRATE_V21_TO_V22: &str = r"
ALTER TABLE plugin_registry ADD COLUMN trust_level TEXT NOT NULL DEFAULT 'official_signed';
ALTER TABLE plugin_registry ADD COLUMN installed_by_user_id TEXT;
ALTER TABLE plugin_registry ADD COLUMN installed_by_device_id TEXT;
";

const MIGRATE_V45_TO_V46: &str = r"
CREATE TABLE IF NOT EXISTS plugin_schedule (
    plugin_id TEXT NOT NULL,
    plugin_version TEXT NOT NULL,
    worker_id TEXT NOT NULL,
    trigger_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    operation TEXT NOT NULL,
    interval_seconds INTEGER,
    catch_up TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0,
    paused INTEGER NOT NULL DEFAULT 0,
    input_json TEXT NOT NULL DEFAULT '{}',
    cursor_json TEXT NOT NULL DEFAULT 'null',
    next_run_at INTEGER,
    last_run_at INTEGER,
    lease_owner TEXT,
    lease_expires_at INTEGER,
    failure_count INTEGER NOT NULL DEFAULT 0,
    backoff_until INTEGER,
    last_error_code TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (plugin_id, trigger_id),
    FOREIGN KEY (plugin_id) REFERENCES plugin_registry(plugin_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_plugin_schedule_due
ON plugin_schedule(enabled, paused, next_run_at, backoff_until, lease_expires_at);
";

const MIGRATE_V46_TO_V47: &str = r"
CREATE TABLE IF NOT EXISTS plugin_event_channel (
    plugin_id TEXT NOT NULL,
    plugin_version TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    worker_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    operation TEXT NOT NULL,
    url TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0,
    connection_state TEXT NOT NULL DEFAULT 'idle',
    last_event_id TEXT,
    failure_count INTEGER NOT NULL DEFAULT 0,
    backoff_until INTEGER,
    last_connected_at INTEGER,
    last_event_at INTEGER,
    last_error_code TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (plugin_id, channel_id),
    FOREIGN KEY (plugin_id) REFERENCES plugin_registry(plugin_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_plugin_event_channel_enabled
ON plugin_event_channel(enabled, backoff_until);

CREATE TABLE IF NOT EXISTS plugin_event_inbox (
    plugin_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    attempt_count INTEGER NOT NULL DEFAULT 0,
    last_error_code TEXT,
    received_at INTEGER NOT NULL,
    delivered_at INTEGER,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (plugin_id, channel_id, event_id),
    FOREIGN KEY (plugin_id, channel_id)
        REFERENCES plugin_event_channel(plugin_id, channel_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_plugin_event_inbox_pending
ON plugin_event_inbox(plugin_id, channel_id, status, received_at);
";

pub(super) fn migrate_v12_to_v13(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(MIGRATE_V12_TO_V13)?;
    write_schema_version(conn, 13)
}

pub(super) fn migrate_v13_to_v14(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(MIGRATE_V13_TO_V14)?;
    write_schema_version(conn, 14)
}

pub(super) fn migrate_v15_to_v16(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(MIGRATE_V15_TO_V16)?;
    write_schema_version(conn, 16)
}

pub(super) fn migrate_v16_to_v17(conn: &Connection) -> rusqlite::Result<()> {
    repair_plugin_worker_tables(conn)?;
    write_schema_version(conn, 17)
}

pub(super) fn repair_plugin_worker_tables(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(MIGRATE_V16_TO_V17)
}

pub(super) fn migrate_v19_to_v20(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(MIGRATE_V19_TO_V20)?;
    write_schema_version(conn, 20)
}

pub(super) fn migrate_v21_to_v22(conn: &Connection) -> rusqlite::Result<()> {
    let plugin_registry_exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='plugin_registry')",
        [],
        |row| row.get(0),
    )?;
    if plugin_registry_exists {
        super::migration::execute_batch_skipping_existing_columns(conn, MIGRATE_V21_TO_V22)?;
    }
    write_schema_version(conn, 22)
}

pub(super) fn migrate_v45_to_v46(conn: &Connection) -> rusqlite::Result<()> {
    let transaction = conn.unchecked_transaction()?;
    transaction.execute_batch(MIGRATE_V45_TO_V46)?;
    write_schema_version(&transaction, 46)?;
    transaction.commit()
}

pub(super) fn migrate_v46_to_v47(conn: &Connection) -> rusqlite::Result<()> {
    let transaction = conn.unchecked_transaction()?;
    transaction.execute_batch(MIGRATE_V46_TO_V47)?;
    write_schema_version(&transaction, 47)?;
    transaction.commit()
}

#[cfg(test)]
mod tests {
    use super::super::migration::{read_schema_version, write_schema_version};
    use super::*;
    use rusqlite::Connection;

    #[test]
    fn v46_failure_does_not_advance_v45_schema_version() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE app_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);")
            .unwrap();
        write_schema_version(&conn, 45).unwrap();
        conn.execute_batch("CREATE TABLE plugin_schedule(dummy TEXT);")
            .unwrap();

        migrate_v45_to_v46(&conn).expect_err("invalid existing table must fail");

        assert_eq!(read_schema_version(&conn).unwrap(), 45);
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master \
                 WHERE type='index' AND name='idx_plugin_schedule_due'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            0
        );
    }

    #[test]
    fn v47_failure_does_not_advance_v46_schema_version() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE app_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);")
            .unwrap();
        write_schema_version(&conn, 46).unwrap();
        conn.execute_batch("CREATE TABLE plugin_event_channel(dummy TEXT);")
            .unwrap();

        migrate_v46_to_v47(&conn).expect_err("invalid existing table must fail");

        assert_eq!(read_schema_version(&conn).unwrap(), 46);
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master \
                 WHERE type='table' AND name='plugin_event_inbox'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            0,
            "later DDL in the failed hop must roll back"
        );
    }
}
