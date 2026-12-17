//! 对话定时（v65 起，表 `thread_schedule` / `thread_schedule_run`）。
//!
//! 长期用户数据：以后每次库升级都不得丢失或重建（迁移只做加法）。读写规则在
//! `task_sched::thread::{store, store_run}`；本文件只管表结构、迁移与开库契约。
//! v64 是 `skill_bundle`，本迁移占 v65。

use rusqlite::{Connection, Transaction, TransactionBehavior};

use super::migration::write_schema_version;

pub const TABLE_THREAD_SCHEDULE: &str = "thread_schedule";
pub const TABLE_THREAD_SCHEDULE_RUN: &str = "thread_schedule_run";
/// 与 `CREATE_THREAD_SCHEDULE` 同步维护；开库校验与读写共用这份列序。
pub const THREAD_SCHEDULE_COLUMNS: &[&str] = &[
    "id",
    "thread_id",
    "workspace_id",
    "title",
    "prompt",
    "rule_kind",
    "rule_expr",
    "timezone",
    "target",
    "permission_profile",
    "status",
    "next_due_at",
    "jitter_ms",
    "run_count",
    "last_run_at",
    "last_run_status",
    "confirmed_at",
    "created_at",
    "updated_at",
];
pub const THREAD_SCHEDULE_RUN_COLUMNS: &[&str] = &[
    "id",
    "schedule_id",
    "source_thread_id",
    "exec_thread_id",
    "title_snapshot",
    "prompt_snapshot",
    "target",
    "permission_profile",
    "due_at",
    "started_at",
    "finished_at",
    "status",
    "delayed",
    "error_code",
    "attention_reason",
    "summary",
    "unread",
    "lease_owner",
    "lease_until",
];
pub const INDEX_THREAD_SCHEDULE_DUE: &str = "idx_thread_schedule_due";
pub const INDEX_THREAD_SCHEDULE_THREAD: &str = "idx_thread_schedule_thread";
pub const INDEX_THREAD_SCHEDULE_RUN_SLOT: &str = "uq_thread_schedule_run_slot";
pub const INDEX_THREAD_SCHEDULE_RUN_INBOX: &str = "idx_thread_schedule_run_inbox";
pub const INDEX_THREAD_SCHEDULE_RUN_QUEUE: &str = "idx_thread_schedule_run_queue";

pub(super) const THREAD_SCHEDULE_TABLE_CONTRACTS: &[(&str, &[&str])] = &[
    (TABLE_THREAD_SCHEDULE, THREAD_SCHEDULE_COLUMNS),
    (TABLE_THREAD_SCHEDULE_RUN, THREAD_SCHEDULE_RUN_COLUMNS),
];
pub(super) const THREAD_SCHEDULE_INDEX_CONTRACTS: &[&str] = &[
    INDEX_THREAD_SCHEDULE_DUE,
    INDEX_THREAD_SCHEDULE_THREAD,
    INDEX_THREAD_SCHEDULE_RUN_SLOT,
    INDEX_THREAD_SCHEDULE_RUN_INBOX,
    INDEX_THREAD_SCHEDULE_RUN_QUEUE,
];

/// 本表迁移写入的 user.db 版本号（v64 是 skill_bundle）。
pub const SCHEMA_VERSION_THREAD_SCHEDULE: u32 = 65;

/// `next_due_at` 为 UTC 毫秒、已含 jitter；绝对单次（`at:`）每次启动与 tick 前重算。
/// 运行记录不加外键：单次任务跑完删行后，记录靠快照列继续显示。
const CREATE_THREAD_SCHEDULE: &str = r"
CREATE TABLE IF NOT EXISTS thread_schedule (
    id                 TEXT PRIMARY KEY,
    thread_id          TEXT NOT NULL,
    workspace_id       TEXT,
    title              TEXT NOT NULL,
    prompt             TEXT NOT NULL,
    rule_kind          TEXT NOT NULL,
    rule_expr          TEXT NOT NULL,
    timezone           TEXT NOT NULL,
    target             TEXT NOT NULL,
    permission_profile TEXT NOT NULL,
    status             TEXT NOT NULL,
    next_due_at        INTEGER,
    jitter_ms          INTEGER NOT NULL DEFAULT 0,
    run_count          INTEGER NOT NULL DEFAULT 0,
    last_run_at        INTEGER,
    last_run_status    TEXT,
    confirmed_at       INTEGER NOT NULL,
    created_at         INTEGER NOT NULL,
    updated_at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_thread_schedule_due ON thread_schedule(status, next_due_at);
CREATE INDEX IF NOT EXISTS idx_thread_schedule_thread ON thread_schedule(thread_id);
CREATE TABLE IF NOT EXISTS thread_schedule_run (
    id                 TEXT PRIMARY KEY,
    schedule_id        TEXT NOT NULL,
    source_thread_id   TEXT NOT NULL,
    exec_thread_id     TEXT,
    title_snapshot     TEXT NOT NULL,
    prompt_snapshot    TEXT NOT NULL,
    target             TEXT NOT NULL,
    permission_profile TEXT NOT NULL,
    due_at             INTEGER NOT NULL,
    started_at         INTEGER,
    finished_at        INTEGER,
    status             TEXT NOT NULL,
    delayed            INTEGER NOT NULL DEFAULT 0,
    error_code         TEXT,
    attention_reason   TEXT,
    summary            TEXT,
    unread             INTEGER NOT NULL DEFAULT 1,
    lease_owner        TEXT,
    lease_until        INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_thread_schedule_run_slot
    ON thread_schedule_run(schedule_id, due_at);
CREATE INDEX IF NOT EXISTS idx_thread_schedule_run_inbox
    ON thread_schedule_run(unread, finished_at);
CREATE INDEX IF NOT EXISTS idx_thread_schedule_run_queue
    ON thread_schedule_run(status, due_at);
";

/// v65：只建表与索引，`IF NOT EXISTS` 保证重复执行不报错、不动已有数据。
pub(super) fn migrate_v64_to_v65(conn: &Connection) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    tx.execute_batch(CREATE_THREAD_SCHEDULE)?;
    write_schema_version(&tx, SCHEMA_VERSION_THREAD_SCHEDULE)?;
    tx.commit()
}

/// 开库校验：两张表的列与五个索引，缺任何一项 fail-fast（与主契约同口径）。
pub(super) fn verify_schema(conn: &Connection) -> rusqlite::Result<()> {
    super::schema_contract_verify::verify_contracts(
        conn,
        THREAD_SCHEDULE_TABLE_CONTRACTS,
        THREAD_SCHEDULE_INDEX_CONTRACTS,
    )
}

#[cfg(test)]
#[path = "thread_schedule_tests.rs"]
mod tests;
