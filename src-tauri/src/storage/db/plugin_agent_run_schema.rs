//! 插件发起 Agent 的审计表 `plugin_agent_run`（Q459 契约 §7）。
//!
//! 每次插件来源的发送写一行（受理、拒绝都记），不存正文；读写与修剪在
//! `plugin::workspace::agent_run_audit`。保留 30 天、不限行数，写入后在同一事务里按
//! `created_at` 删过期行，所以只建 `created_at` 一个索引（没有按插件查的查询，不建
//! `plugin_id` 索引）。不加外键：卸载插件不删审计行，`purge_data` 也不清这张表。
//! v66 归 Q-84，本迁移占 v67（v66 → v67）。

use rusqlite::{Connection, Transaction, TransactionBehavior};

use super::migration::write_schema_version;

/// 本表迁移写入的 user.db 版本号（v66 归 Q-84）。
pub const SCHEMA_VERSION_PLUGIN_AGENT_RUN: u32 = 67;

pub const TABLE_PLUGIN_AGENT_RUN: &str = "plugin_agent_run";
/// 与 `CREATE_PLUGIN_AGENT_RUN` 同步维护；开库校验与读写共用这份列序。
pub const PLUGIN_AGENT_RUN_COLUMNS: &[&str] = &[
    "run_id",
    "plugin_id",
    "plugin_version",
    "workspace_id",
    "surface_kind",
    "thread_id",
    "model_key",
    "summon",
    "has_capture",
    "outcome",
    "reject_code",
    "created_at",
];
/// 过期修剪（`created_at < ?`）走的索引。
pub const IDX_PLUGIN_AGENT_RUN_CREATED: &str = "idx_plugin_agent_run_created";

pub(super) const PLUGIN_AGENT_RUN_TABLE_CONTRACTS: &[(&str, &[&str])] =
    &[(TABLE_PLUGIN_AGENT_RUN, PLUGIN_AGENT_RUN_COLUMNS)];
pub(super) const PLUGIN_AGENT_RUN_INDEX_CONTRACTS: &[&str] = &[IDX_PLUGIN_AGENT_RUN_CREATED];

/// `created_at` 是 UTC 毫秒；`summon` 只存名称清单的 JSON；`outcome` 是 accepted / rejected。
const CREATE_PLUGIN_AGENT_RUN: &str = r"
CREATE TABLE IF NOT EXISTS plugin_agent_run (
    run_id         TEXT PRIMARY KEY,
    plugin_id      TEXT NOT NULL,
    plugin_version TEXT,
    workspace_id   TEXT,
    surface_kind   TEXT NOT NULL,
    thread_id      TEXT,
    model_key      TEXT,
    summon         TEXT,
    has_capture    INTEGER NOT NULL DEFAULT 0,
    outcome        TEXT NOT NULL,
    reject_code    TEXT,
    created_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_plugin_agent_run_created ON plugin_agent_run(created_at);
";

/// 建表与索引；`IF NOT EXISTS` 保证重复执行不报错、不动已有数据。事务由调用方（迁移）开。
pub(super) fn create_tables(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(CREATE_PLUGIN_AGENT_RUN)
}

/// v66 → v67：建表与索引、写版本号在一个 IMMEDIATE 事务里；只做加法，重复执行不动已有行。
pub(super) fn migrate_v66_to_v67(conn: &Connection) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    create_tables(&tx)?;
    write_schema_version(&tx, SCHEMA_VERSION_PLUGIN_AGENT_RUN)?;
    tx.commit()
}

/// 开库校验：表的列与索引，缺任何一项 fail-fast（与主契约同口径）。
pub(super) fn verify_schema(conn: &Connection) -> rusqlite::Result<()> {
    super::schema_contract_verify::verify_contracts(
        conn,
        PLUGIN_AGENT_RUN_TABLE_CONTRACTS,
        PLUGIN_AGENT_RUN_INDEX_CONTRACTS,
    )
}

#[cfg(test)]
#[path = "plugin_agent_run_schema_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "plugin_agent_run_version_tests.rs"]
mod version_tests;
