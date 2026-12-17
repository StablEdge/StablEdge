//! 双向同步（41-4）的建表。单独成文件、单独成函数，在 `issues::migrations::STEPS` 里是
//! v2 → v3（排在 41-3 外部任务准入的 v1 → v2 之后）；v11 的路由表见 [`create_sync_route_table`]。
//! 只有表结构，Me 档也建：库结构两边一致，版本号才能对得上。
//!
//! - `issue_sync_binding`：每平台一行，同步到哪个仓库 / 空间；`revision` 是保存时的基准版本号。
//! - `issue_sync_cursor`：拉取游标（外部更新时间 + 分页续传标记）。
//! - `issue_sync_map`：本机任务 ↔ 外部对象，带外部基准版本与本机已推送到的版本。
//! - `issue_sync_outbox`：持久化出站队列（先落库再发送）。
//! - `issue_sync_receipt`：出站回执，只追加、永久保留。
//! - `issue_sync_seen`：已处理的外部变更（确定性 id 去重）。
//! - `issue_sync_inbound`：41-3 合并前的占位落库表。生产出口改为直接进准入后不再写入，
//!   表保留（不删表、不改迁移号），只有测试用的 `RecordingSink` 写它。
//! - `issue_sync_conflict`：外部改了镜像字段、已按本机覆盖的提示，进收件箱。

use super::route::SYNC_ROUTE_TABLE;
use rusqlite::Transaction;

/// 只追加的同步表（装禁止改删的触发器）。
pub const SYNC_APPEND_ONLY_TABLES: &[&str] = &["issue_sync_receipt"];

pub fn migrate_sync_tables(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS issue_sync_binding (
             platform        TEXT PRIMARY KEY,
             target          TEXT NOT NULL,
             options_json    TEXT NOT NULL,
             enabled         INTEGER NOT NULL,
             revision        INTEGER NOT NULL,
             enabled_at      INTEGER,
             last_pull_at    INTEGER,
             next_pull_at    INTEGER NOT NULL DEFAULT 0,
             pull_failures   INTEGER NOT NULL DEFAULT 0,
             last_error_code TEXT,
             updated_at      INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS issue_sync_cursor (
             platform   TEXT PRIMARY KEY,
             target     TEXT NOT NULL,
             since_ms   INTEGER,
             page_token TEXT,
             updated_at INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS issue_sync_map (
             issue_id        TEXT NOT NULL REFERENCES issue (id),
             platform        TEXT NOT NULL,
             target          TEXT NOT NULL,
             external_id     TEXT NOT NULL,
             url             TEXT NOT NULL,
             remote_version  TEXT NOT NULL,
             local_revision  INTEGER NOT NULL,
             comment_at      INTEGER NOT NULL DEFAULT 0,
             created_at      INTEGER NOT NULL,
             updated_at      INTEGER NOT NULL,
             PRIMARY KEY (issue_id, platform)
         );
         CREATE UNIQUE INDEX IF NOT EXISTS idx_issue_sync_map_external
             ON issue_sync_map (platform, target, external_id);
         CREATE TABLE IF NOT EXISTS issue_sync_outbox (
             seq              INTEGER PRIMARY KEY AUTOINCREMENT,
             issue_id         TEXT NOT NULL REFERENCES issue (id),
             platform         TEXT NOT NULL,
             op               TEXT NOT NULL,
             fields_json      TEXT NOT NULL,
             base_revision    INTEGER NOT NULL,
             comment_at       INTEGER NOT NULL,
             state            TEXT NOT NULL,
             attempts         INTEGER NOT NULL DEFAULT 0,
             next_attempt_at  INTEGER NOT NULL,
             last_error_code  TEXT,
             created_at       INTEGER NOT NULL,
             updated_at       INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_issue_sync_outbox_due
             ON issue_sync_outbox (platform, state, next_attempt_at, seq);
         CREATE TABLE IF NOT EXISTS issue_sync_receipt (
             id             TEXT PRIMARY KEY,
             outbox_seq     INTEGER NOT NULL,
             issue_id       TEXT NOT NULL,
             platform       TEXT NOT NULL,
             op             TEXT NOT NULL,
             attempt        INTEGER NOT NULL,
             result         TEXT NOT NULL,
             code           TEXT NOT NULL,
             external_id    TEXT,
             remote_version TEXT,
             at             INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_issue_sync_receipt_issue
             ON issue_sync_receipt (issue_id, at);
         CREATE TABLE IF NOT EXISTS issue_sync_seen (
             change_id TEXT PRIMARY KEY,
             platform  TEXT NOT NULL,
             at        INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS issue_sync_inbound (
             change_id    TEXT PRIMARY KEY,
             platform     TEXT NOT NULL,
             issue_id     TEXT,
             payload_json TEXT NOT NULL,
             state        TEXT NOT NULL,
             at           INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_issue_sync_inbound_state
             ON issue_sync_inbound (state, at);
         CREATE TABLE IF NOT EXISTS issue_sync_conflict (
             id          TEXT PRIMARY KEY,
             issue_id    TEXT NOT NULL,
             platform    TEXT NOT NULL,
             external_id TEXT NOT NULL,
             link        TEXT NOT NULL,
             detail      TEXT NOT NULL,
             dismissed   INTEGER NOT NULL DEFAULT 0,
             at          INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_issue_sync_conflict_open
             ON issue_sync_conflict (dismissed, at);",
    )
}

/// v10 → v11 的建表部分：每任务同步路由表（Q307）。团队版建完再按已有映射回填
/// （`sync::routes::migrate_sync_route_table`）；Me 档没有同步，只建表。
pub fn create_sync_route_table(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(&format!(
        "CREATE TABLE IF NOT EXISTS {SYNC_ROUTE_TABLE} (
             issue_id   TEXT NOT NULL REFERENCES issue (id),
             platform   TEXT NOT NULL,
             target     TEXT NOT NULL,
             created_at INTEGER NOT NULL,
             PRIMARY KEY (issue_id, platform, target)
         );
         CREATE INDEX IF NOT EXISTS idx_issue_sync_route_platform
             ON {SYNC_ROUTE_TABLE} (platform, target);"
    ))
}
