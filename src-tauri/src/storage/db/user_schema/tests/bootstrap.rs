//! 打开即迁移、建表与修复、企业 Skill 表换代（v42）。

use super::*;

#[test]
fn open_user_db_creates_tables() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).expect("open");
    assert_eq!(read_schema_version(&conn).unwrap(), USER_SCHEMA_VERSION);
    assert!(table_exists(&conn, TABLE_MEMORY_ENTRY));
    assert!(table_exists(&conn, TABLE_MEMORY_IMPORT));
    assert!(table_exists(&conn, TABLE_MEMORY_ENTRY_REVISION));
    assert!(table_exists(&conn, TABLE_MEMORY_ENTRY_AUDIT));
    let memory_audit_approval_columns: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM pragma_table_info('memory_entry_audit')
             WHERE name IN (
                'approval_receipt_id','decision_source','parent_thread_id','tool_call_id'
             )",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        memory_audit_approval_columns, 4,
        "memory audit 应包含完整审批绑定列集"
    );
    assert!(index_exists(&conn, "idx_memory_audit_approval_receipt"));
    assert!(table_exists(&conn, "rule_proposal"));
    assert!(table_exists(&conn, "rule_proposal_audit"));
    assert!(table_exists(&conn, "rule_proposal_receipt"));
    assert!(table_exists(&conn, "subagent_instance"));
    assert!(table_exists(&conn, "subagent_checkpoint"));
    assert!(table_exists(&conn, "plugin_event_channel"));
    assert!(table_exists(&conn, "plugin_event_inbox"));
    assert!(index_exists(&conn, "idx_plugin_event_inbox_pending"));
    // v8：SSH 远程项目两表。
    assert!(table_exists(&conn, "ssh_profile"));
    assert!(table_exists(&conn, "ssh_known_host"));
    assert!(!table_exists(&conn, "cli_registry"));
    let output_cols: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM pragma_table_info('output')
             WHERE name IN (
                'id','idempotency_key','workspace_uuid','thread_id','turn_id','stream_id',
                'tool_call_id','file_name','stored_path','file_size','mime_type',
                'title','description','source','primary','created_at'
             )",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(output_cols, 16, "output 应包含完整最终产物列集");
    let output_indexes: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master
             WHERE type='index' AND name IN (
                'idx_output_created_cursor','idx_output_thread_created',
                'idx_output_workspace_created'
             )",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        output_indexes, 3,
        "output 应包含 cursor、thread 与 workspace 索引"
    );
    for table in [
        "plugin_publisher_key",
        "plugin_worker_grant",
        "plugin_worker_resolution",
        "global_worker_service",
        "plugin_worker_runtime",
        "plugin_worker_audit",
    ] {
        assert!(table_exists(&conn, table), "缺少 Worker 表: {table}");
    }
}

#[test]
fn open_user_db_repairs_missing_approval_grant_table_without_reset() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).expect("create");
    conn.execute(
        "INSERT INTO runtime_state (key, value) VALUES ('repair_sentinel', 'preserved')",
        [],
    )
    .unwrap();
    conn.execute("DROP TABLE rule_proposal_approval_grant", [])
        .unwrap();
    drop(conn);

    let repaired = open_user_db(dir.path()).expect("repair");
    assert!(table_exists(&repaired, "rule_proposal_approval_grant"));
    let sentinel: String = repaired
        .query_row(
            "SELECT value FROM runtime_state WHERE key = 'repair_sentinel'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(sentinel, "preserved");
}

#[test]
fn v35_adds_workspace_scoped_terminal_history() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).expect("create current schema");
    conn.execute_batch(
        "DROP TABLE terminal_command_history;
         DROP INDEX IF EXISTS idx_terminal_history_shell_time;
         DROP INDEX IF EXISTS idx_terminal_history_workspace_time;",
    )
    .unwrap();
    write_schema_version(&conn, 34).unwrap();
    drop(conn);

    let conn = open_user_db(dir.path()).expect("migrate v34 to v35");
    assert_eq!(read_schema_version(&conn).unwrap(), USER_SCHEMA_VERSION);
    assert!(table_exists(&conn, "terminal_command_history"));
    assert!(index_exists(&conn, "idx_terminal_history_shell_time"));
    assert!(index_exists(&conn, "idx_terminal_history_workspace_time"));
}

/// v42 必须对 v34–v41 任一中间版本幂等：旧表存在则删、不存在也不报错，最终形态一致。
#[test]
fn v42_drops_legacy_enterprise_tables_from_any_intermediate_version() {
    use crate::storage::db::enterprise_skill_schema::{
        LEGACY_ENTERPRISE_SKILL_INDEXES, LEGACY_ENTERPRISE_SKILL_TABLES,
    };
    for start_version in [34u32, 36, 38, 40, 41] {
        let dir = tempdir().unwrap();
        let conn = open_user_db(dir.path()).expect("create current schema");
        conn.execute_batch(
            "DROP TABLE enterprise_skill_entries;
             DROP TABLE enterprise_skill_installations;
             DROP TABLE enterprise_skill_sync_state;
             CREATE TABLE enterprise_skill_metadata (skill_name TEXT PRIMARY KEY);
             CREATE TABLE company_skill_state (skill_uuid TEXT PRIMARY KEY, x INTEGER);
             CREATE INDEX idx_company_skill_state_action ON company_skill_state(x);
             CREATE TABLE company_member_script_mapping (skill_uuid TEXT, y TEXT);
             CREATE INDEX idx_company_member_script_subject
               ON company_member_script_mapping(y);",
        )
        .unwrap();
        write_schema_version(&conn, start_version).unwrap();
        drop(conn);

        let conn = open_user_db(dir.path())
            .unwrap_or_else(|e| panic!("migrate v{start_version} to v42: {e}"));
        assert_eq!(read_schema_version(&conn).unwrap(), USER_SCHEMA_VERSION);
        for table in LEGACY_ENTERPRISE_SKILL_TABLES {
            assert!(!table_exists(&conn, table), "legacy table {table} survived");
        }
        for index in LEGACY_ENTERPRISE_SKILL_INDEXES {
            assert!(!index_exists(&conn, index), "legacy index {index} survived");
        }
        assert!(table_exists(&conn, "enterprise_skill_entries"));
        assert!(table_exists(&conn, "enterprise_skill_installations"));
        assert!(table_exists(&conn, "enterprise_skill_sync_state"));
        assert!(table_exists(&conn, "skill_registry"));
    }
}

/// 全新库直接落到 v42：不得留下任何旧企业表，且新表不含正文 / 密钥 / 路径列。
#[test]
fn v42_fresh_database_has_only_new_enterprise_tables() {
    use crate::storage::db::enterprise_skill_schema::LEGACY_ENTERPRISE_SKILL_TABLES;
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    for table in LEGACY_ENTERPRISE_SKILL_TABLES {
        assert!(!table_exists(&conn, table));
    }
    for table in [
        "enterprise_skill_entries",
        "enterprise_skill_installations",
        "enterprise_skill_sync_state",
    ] {
        let forbidden: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info(?1)
                 WHERE name IN ('instructions','body','source_path','dir_hash',
                                'ciphertext','plaintext','data_key','nonce',
                                'script_key','private_key')",
                [table],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(forbidden, 0, "{table} must not carry body/key/path columns");
    }
    // CHECK：removed 必须带 reason，其它状态不得带。
    let ok = conn.execute(
        "INSERT INTO enterprise_skill_entries (
            skill_uuid, company_uuid, name, publish_level, body_access, delivery,
            current_version_uuid, availability, updated_at
         ) VALUES ('s1','c1','n','company','sealed','dab_protected','v1','available',1)",
        [],
    );
    assert!(ok.is_ok());
    let bad = conn.execute(
        "INSERT INTO enterprise_skill_entries (
            skill_uuid, company_uuid, name, publish_level, body_access, delivery,
            current_version_uuid, availability, updated_at
         ) VALUES ('s2','c1','n','company','sealed','dab_protected','v1','removed',1)",
        [],
    );
    assert!(bad.is_err(), "removed without reason must be rejected");
    let pinned_without_version = conn.execute(
        "INSERT INTO enterprise_skill_installations (
            installation_uuid, company_uuid, skill_uuid, device_uuid,
            installed_version_uuid, install_type, update_policy, installed_at, updated_at
         ) VALUES ('i1','c1','s1','d1','v1','sealed_orchestrated','pinned','t','t')",
        [],
    );
    assert!(pinned_without_version.is_err());
}

/// v42 迁移重跑（例如中途崩溃后）不得报错，新表保持不变。
#[test]
fn v42_migration_is_idempotent_on_rerun() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute(
        "INSERT INTO enterprise_skill_sync_state (company_uuid, catalog_revision, updated_at)
         VALUES ('c1', 7, 1)",
        [],
    )
    .unwrap();
    write_schema_version(&conn, 41).unwrap();
    drop(conn);
    let conn = open_user_db(dir.path()).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), USER_SCHEMA_VERSION);
    let revision: i64 = conn
        .query_row(
            "SELECT catalog_revision FROM enterprise_skill_sync_state WHERE company_uuid='c1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(revision, 7);
}
