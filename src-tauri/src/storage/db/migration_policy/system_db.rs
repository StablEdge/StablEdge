//! `system.db` 的迁移原子性审计记录。

use super::{AtomicityStatus, MigrationAtomicityRecord};

pub(super) const SYSTEM_DB: &[MigrationAtomicityRecord] = &[
    MigrationAtomicityRecord {
        database: "system.db",
        component: "system_schema",
        through_version: 8,
        status: AtomicityStatus::NonAtomicLegacy,
        note: "v0-v8 contain DDL and separate schema-version writes",
    },
    MigrationAtomicityRecord {
        database: "system.db",
        component: "identity_scope_alias_v2",
        through_version: 9,
        status: AtomicityStatus::Atomic,
        note: "v8-v9 creates the v2 alias contract and writes the version in one transaction",
    },
    MigrationAtomicityRecord {
        database: "system.db",
        component: "identity_scope_alias_v2_storage_uniqueness",
        through_version: 10,
        status: AtomicityStatus::Atomic,
        note: "v9-v10 adds the physical target uniqueness index and version in one transaction",
    },
];
