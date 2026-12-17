//! SQLite migration 原子性基线。
//!
//! 历史迁移只登记、不追写；任何 schema 版本提升都必须先更新本清单，并将新 hop
//! 的 DDL、数据转换与 schema version 写入同一个事务。
#![allow(dead_code)] // 当前由门禁测试消费；S3 诊断 UI 再读取完整清单。

mod standalone_dbs;
mod system_db;
mod user_db;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AtomicityStatus {
    Atomic,
    NonAtomicLegacy,
    VersionOnlyLegacy,
    PostMigrationWrite,
}

#[derive(Debug, Clone, Copy)]
pub struct MigrationAtomicityRecord {
    pub database: &'static str,
    pub component: &'static str,
    pub through_version: u32,
    pub status: AtomicityStatus,
    pub note: &'static str,
}

pub const SYSTEM_DB_AUDITED_VERSION: u32 = 10;
pub const USER_DB_AUDITED_VERSION: u32 = 68;

/// 按库分组的审计清单：system.db、user.db、独立库，顺序与拆分前的平铺清单一致。
pub static MIGRATION_ATOMICITY_AUDIT: &[&[MigrationAtomicityRecord]] = &[
    system_db::SYSTEM_DB,
    user_db::USER_DB,
    standalone_dbs::STANDALONE_DBS,
];

/// 按清单顺序遍历全部审计记录。
pub fn audit_records() -> impl Iterator<Item = &'static MigrationAtomicityRecord> {
    MIGRATION_ATOMICITY_AUDIT
        .iter()
        .flat_map(|records| records.iter())
}

#[cfg(test)]
mod tests;
