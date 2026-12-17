//! `user.db` 的迁移原子性审计记录。新增 schema 版本时在末尾追加记录，并同步
//! `USER_DB_AUDITED_VERSION`。

use super::{AtomicityStatus, MigrationAtomicityRecord, USER_DB_AUDITED_VERSION};

pub(super) const USER_DB: &[MigrationAtomicityRecord] = &[
    MigrationAtomicityRecord {
        database: "user.db",
        component: "user_schema_v0_v27",
        through_version: 27,
        status: AtomicityStatus::NonAtomicLegacy,
        note: "legacy core hops predate the transaction invariant",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "memory_and_rules",
        through_version: 32,
        status: AtomicityStatus::Atomic,
        note: "newer memory and rule-proposal hops own transactions",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "terminal_history_import",
        through_version: 35,
        status: AtomicityStatus::PostMigrationWrite,
        note: "legacy database import runs after the versioned migration",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "enterprise_skill_legacy_noop",
        through_version: 41,
        status: AtomicityStatus::VersionOnlyLegacy,
        note: "legacy hops only advance the version before the transactional rebuild",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "enterprise_skill",
        through_version: 44,
        status: AtomicityStatus::Atomic,
        note: "enterprise skill rebuild hops are transactional",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "plugin_schema_legacy",
        through_version: 45,
        status: AtomicityStatus::NonAtomicLegacy,
        note: "several plugin repair hops write schema version separately",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "plugin_credentials_and_oauth",
        through_version: 47,
        status: AtomicityStatus::Atomic,
        note: "v45-v47 execute DDL and schema-version writes in per-hop transactions",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "credential_registry",
        through_version: 48,
        status: AtomicityStatus::Atomic,
        note: "v47-v48 creates the non-secret credential registry in one transaction",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "segment_rows",
        through_version: 49,
        status: AtomicityStatus::Atomic,
        note: "v48-v49 creates segment_row, converts every legacy blob with a round-trip check \
               and writes the version in one transaction",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "memory_kind_layering",
        through_version: 50,
        status: AtomicityStatus::Atomic,
        note: "v49-v50 adds memory kind/title, rebuilds audit and FTS, classifies entries and \
               writes the version in one IMMEDIATE transaction",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "thread_context_cycle",
        through_version: 51,
        status: AtomicityStatus::Atomic,
        note: "v50-v51 creates the per-thread context cycle table and writes the version in one \
               IMMEDIATE transaction",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "thread_turn_interrupt",
        through_version: 52,
        status: AtomicityStatus::Atomic,
        note: "v51-v52 creates the per-thread turn interrupt table and writes the version in one \
               IMMEDIATE transaction",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "subagent_sandbox",
        through_version: 53,
        status: AtomicityStatus::Atomic,
        note: "v52-v53 creates the subagent sandbox slot table and writes the version in one \
               IMMEDIATE transaction",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "subagent_branch",
        through_version: 54,
        status: AtomicityStatus::Atomic,
        note: "v53-v54 creates the subagent branch table with its ref index and writes the \
               version in one IMMEDIATE transaction",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "subagent_idle_instance",
        through_version: 55,
        status: AtomicityStatus::Atomic,
        note: "v54-v55 creates the subagent idle instance table and writes the version in one \
               IMMEDIATE transaction",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "peer_message",
        through_version: 56,
        status: AtomicityStatus::Atomic,
        note: "v55-v56 creates the peer message table with its inbox index and writes the \
               version in one IMMEDIATE transaction",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "subagent_branch_repo_key",
        through_version: 57,
        status: AtomicityStatus::Atomic,
        note: "v56-v57 rebuilds the subagent branch table with a (thread, repo, name) key, copies \
               rows, recreates its indexes and writes the version in one IMMEDIATE transaction",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "thread_memory",
        through_version: 58,
        status: AtomicityStatus::Atomic,
        note: "v57-v58 creates the thread memory table with its thread index and writes the \
               version in one IMMEDIATE transaction",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "workspace_sort_order",
        through_version: 59,
        status: AtomicityStatus::Atomic,
        note: "v58-v59 adds the nullable workspace sort_order column when missing and writes \
               the version in one IMMEDIATE transaction",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "mcp_tables",
        through_version: 60,
        status: AtomicityStatus::Atomic,
        note: "v59-v60 creates the six local MCP tables with their indexes and writes the \
               version in one IMMEDIATE transaction",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "thread_link",
        through_version: 61,
        status: AtomicityStatus::Atomic,
        note: "v60-v61 creates the thread link table with its master index and writes the \
               version in one IMMEDIATE transaction",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "thread_question",
        through_version: crate::storage::db::thread_question::SCHEMA_VERSION_THREAD_QUESTION,
        status: AtomicityStatus::Atomic,
        note: "v61-v62 creates the thread question table with its master and inbox indexes \
               and writes the version in one IMMEDIATE transaction",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "thread_error_notice",
        through_version:
            crate::storage::db::thread_error_notice::SCHEMA_VERSION_THREAD_ERROR_NOTICE,
        status: AtomicityStatus::Atomic,
        note: "v62-v63 creates the thread_error_notice table and writes the version in one \
               IMMEDIATE transaction; v62 is thread_question",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "skill_bundle",
        through_version: crate::storage::db::skill_bundle::SCHEMA_VERSION_SKILL_BUNDLE,
        status: AtomicityStatus::Atomic,
        note: "v63-v64 creates skill_bundle, skill_bundle_member and skill_ability_link with \
               their indexes (IF NOT EXISTS) and writes the version in one IMMEDIATE transaction",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "thread_schedule",
        through_version: crate::storage::db::thread_schedule::SCHEMA_VERSION_THREAD_SCHEDULE,
        status: AtomicityStatus::Atomic,
        note: "v64-v65 creates thread_schedule and thread_schedule_run with their five indexes \
               (IF NOT EXISTS) and writes the version in one IMMEDIATE transaction",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "secret_env_group",
        through_version:
            crate::storage::db::secret_env_group_schema::SCHEMA_VERSION_SECRET_ENV_GROUP,
        status: AtomicityStatus::Atomic,
        note: "v65-v66 creates secret_env_group and secret_env_group_member with the member index \
               (IF NOT EXISTS) and writes the version in one IMMEDIATE transaction; pure DDL, not a \
               data conversion. The legacy index.json group strings are converted lazily per scope \
               inside one IMMEDIATE transaction guarded by a runtime_state marker, index.json is \
               only read",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "plugin_agent_run",
        through_version:
            crate::storage::db::plugin_agent_run_schema::SCHEMA_VERSION_PLUGIN_AGENT_RUN,
        status: AtomicityStatus::Atomic,
        note: "v66-v67 creates plugin_agent_run with its created_at index (IF NOT EXISTS) and \
               writes the version in one IMMEDIATE transaction; v66 is Q-84",
    },
    MigrationAtomicityRecord {
        database: "user.db",
        component: "power_pack",
        through_version: USER_DB_AUDITED_VERSION,
        status: AtomicityStatus::Atomic,
        note: "v67-v68 creates power_pack and power_pack_member with the member index \
               (IF NOT EXISTS) and writes the version in one IMMEDIATE transaction; new tables \
               only, no existing table is altered",
    },
];
