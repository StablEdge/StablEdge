//! 独立 SQLite 库（ui_prefs / focus / team / issues / tap / browser_* / sidecar）的迁移原子性审计记录。

use super::{AtomicityStatus, MigrationAtomicityRecord};

pub(super) const STANDALONE_DBS: &[MigrationAtomicityRecord] = &[
    MigrationAtomicityRecord {
        database: "ui_prefs.db",
        component: "ui_preferences",
        through_version: 1,
        status: AtomicityStatus::NonAtomicLegacy,
        note: "single legacy create-and-version hop without explicit transaction",
    },
    MigrationAtomicityRecord {
        database: "focus.db",
        component: "focus_store",
        through_version: crate::focus::store::FOCUS_SCHEMA_VERSION,
        status: AtomicityStatus::Atomic,
        note: "v0-v1 creates focus tables and writes the schema version in one transaction",
    },
    MigrationAtomicityRecord {
        database: "team.db",
        component: "team_store",
        through_version: crate::team::constants::TEAM_SCHEMA_VERSION,
        status: AtomicityStatus::Atomic,
        note: "v0-v1 creates role and team tables and writes the schema version in one transaction",
    },
    MigrationAtomicityRecord {
        database: "issues.db",
        component: "issues_store",
        through_version: crate::issues::constants::ISSUES_SCHEMA_VERSION,
        status: AtomicityStatus::Atomic,
        note: "v0-v1 creates issue, delivery, mandate and audit tables plus append-only triggers; v1-v2 adds external intake tables; v2-v3 adds sync binding, cursor, map, outbox, receipt, seen, inbound and conflict tables; v3-v4 adds the agent intake suggestion table; v4-v5 adds nullable actor_display and note columns to issue_intake; v5-v6 adds a nullable type column to issue and issue_intake (checks pragma_table_info first); v6-v7 adds kind and nullable issue_id columns plus an index to issue_side_effect (checks columns first, idempotent); v10-v11 creates the issue_sync_route table and backfills it from issue_sync_map with INSERT OR IGNORE, skipping system platforms (idempotent); v11-v12 creates the issue_ext_item, issue_ext_decision, issue_ext_audit_outbox and issue_ext_audit_context tables with their indexes (CREATE IF NOT EXISTS, idempotent, no existing rows rewritten; a v12 db cannot be opened by older builds, so rollback is only via upgrade backups); all steps run in one IMMEDIATE transaction",
    },
    MigrationAtomicityRecord {
        database: "tap.db",
        component: "tap_data",
        through_version: 1,
        status: AtomicityStatus::NonAtomicLegacy,
        note: "independent SQLite store uses idempotent schema bootstrap without a version transaction",
    },
    MigrationAtomicityRecord {
        database: "browser_history.db",
        component: "browser_history",
        through_version: 1,
        status: AtomicityStatus::NonAtomicLegacy,
        note: "independent SQLite store uses idempotent schema bootstrap",
    },
    MigrationAtomicityRecord {
        database: "browser_stats.db",
        component: "browser_stats",
        through_version: 1,
        status: AtomicityStatus::NonAtomicLegacy,
        note: "independent SQLite store uses idempotent schema bootstrap",
    },
    MigrationAtomicityRecord {
        database: "browser_credentials.db",
        component: "browser_credentials",
        through_version: 3,
        status: AtomicityStatus::NonAtomicLegacy,
        note: "v3 is transactional; v1-v2 predate the transaction invariant",
    },
    MigrationAtomicityRecord {
        database: "llm_usage.db",
        component: "sidecar_usage",
        through_version: 1,
        status: AtomicityStatus::Atomic,
        note: "sidecar schema bootstrap and app_meta version write use one IMMEDIATE transaction",
    },
    MigrationAtomicityRecord {
        database: "harness_state.db",
        component: "sidecar_harness",
        through_version: 1,
        status: AtomicityStatus::Atomic,
        note: "sidecar schema bootstrap and app_meta version write use one IMMEDIATE transaction",
    },
    MigrationAtomicityRecord {
        database: "llm_audit.db",
        component: "sidecar_payload_audit",
        through_version: 1,
        status: AtomicityStatus::Atomic,
        note: "cache-scoped audit schema and app_meta version write use one transaction",
    },
];
