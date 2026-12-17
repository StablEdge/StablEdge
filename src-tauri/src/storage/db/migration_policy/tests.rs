//! migration_policy 原子性基线的门禁测试。

use super::*;
use crate::storage::db::system_schema::SYSTEM_SCHEMA_VERSION;
use crate::storage::db::user_schema::USER_SCHEMA_VERSION;

#[test]
fn schema_version_bumps_require_audit_baseline_update() {
    assert_eq!(SYSTEM_SCHEMA_VERSION, SYSTEM_DB_AUDITED_VERSION);
    assert_eq!(USER_SCHEMA_VERSION, USER_DB_AUDITED_VERSION);
}

#[test]
fn every_database_has_an_explicit_atomicity_classification() {
    for database in [
        "system.db",
        "user.db",
        "ui_prefs.db",
        "focus.db",
        "team.db",
        "issues.db",
        "tap.db",
        "browser_history.db",
        "browser_stats.db",
        "browser_credentials.db",
        "llm_usage.db",
        "harness_state.db",
        "llm_audit.db",
    ] {
        assert!(
            audit_records().any(|record| record.database == database),
            "missing migration audit for {database}"
        );
    }
}

#[test]
fn migrations_created_after_s0_are_atomic() {
    for record in audit_records() {
        let is_new = match record.database {
            "system.db" => record.through_version >= 9,
            "user.db" => record.through_version >= 46,
            "ui_prefs.db" => record.through_version >= 2,
            "focus.db" | "team.db" | "issues.db" => true,
            _ => false,
        };
        if is_new {
            assert_eq!(
                record.status,
                AtomicityStatus::Atomic,
                "new migration must be atomic: {}:{}",
                record.database,
                record.component
            );
        }
    }
}
