//! 运行时列契约：审计 / 回执 / 账本表与同版本列漂移。

use super::*;

#[test]
fn audit_receipt_and_ledger_tables_match_runtime_contracts() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).expect("open");
    for (table, required_columns) in USER_DB_TABLE_CONTRACTS {
        assert_required_columns(&conn, table, required_columns);
    }
    assert_columns(
        &conn,
        "memory_entry_audit",
        &[
            "audit_id",
            "entry_id",
            "revision",
            "action",
            "scope",
            "workspace_uuid",
            "occurred_at",
            "approval_receipt_id",
            "decision_source",
            "parent_thread_id",
            "tool_call_id",
        ],
    );
    assert_columns(
        &conn,
        "rule_proposal_receipt",
        &[
            "receipt_id",
            "proposal_id",
            "before_hash",
            "after_hash",
            "thread_id",
            "tool_call_id",
            "decision",
            "issued_at_ms",
            "expires_at_ms",
            "consumed_at_ms",
            "workspace_uuid",
            "member_id",
            "target_path",
            "proposal_revision",
            "chain_revision",
        ],
    );
    assert_columns(
        &conn,
        "rule_proposal_audit",
        &[
            "id",
            "proposal_id",
            "event",
            "result",
            "before_hash",
            "after_hash",
            "thread_id",
            "tool_call_id",
            "receipt_id",
            "occurred_at_ms",
            "tracked",
            "member_id",
            "target_path",
            "scope_root",
            "proposal_revision",
        ],
    );
    assert_columns(
        &conn,
        "rule_proposal_approval_grant",
        &[
            "approval_id",
            "approved",
            "issued_at_ms",
            "expires_at_ms",
            "consumed_at_ms",
        ],
    );
    assert_columns(
        &conn,
        "plugin_worker_grant",
        &[
            "plugin_id",
            "worker_id",
            "permission",
            "scope_id",
            "policy",
            "granted",
            "granted_at",
            "revoked_at",
        ],
    );
    assert_columns(
        &conn,
        "plugin_worker_audit",
        &[
            "audit_id",
            "request_id",
            "plugin_id",
            "plugin_version",
            "worker_id",
            "worker_instance_id",
            "service_id",
            "layer",
            "method",
            "policy",
            "status",
            "error_code",
            "duration_ms",
            "created_at",
        ],
    );
    assert_columns(
        &conn,
        "quota_request_ledger",
        &[
            "request_id",
            "capability",
            "snapshot_revision",
            "created_at",
            "state",
            "payload_hash",
            "estimated_units",
            "actual_units",
            "reservation_id",
            "response_json",
            "last_error_code",
            "updated_at",
            "server_snapshot_revision",
        ],
    );
}

#[test]
fn v33_repairs_current_known_receipt_column_drift() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute(
        "ALTER TABLE rule_proposal_receipt DROP COLUMN chain_revision",
        [],
    )
    .unwrap();
    write_schema_version(&conn, 32).unwrap();
    drop(conn);

    let conn = open_user_db(dir.path()).expect("v33 repair");
    assert_eq!(read_schema_version(&conn).unwrap(), USER_SCHEMA_VERSION);
    let repaired: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM pragma_table_info('rule_proposal_receipt')
             WHERE name='chain_revision'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(repaired);
}

#[test]
fn runtime_contract_rejects_same_version_column_drift() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute(
        "ALTER TABLE rule_proposal_receipt DROP COLUMN chain_revision",
        [],
    )
    .unwrap();
    drop(conn);

    let error = open_user_db(dir.path()).expect_err("v33 drift must fail fast");
    assert!(error.to_string().contains("USER_DB_SCHEMA_MISMATCH"));
}
