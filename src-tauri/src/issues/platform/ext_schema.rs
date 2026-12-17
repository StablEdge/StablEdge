//! v11 → v12（0.4.7 §A2「schema 版本」）：外部任务平台的三张表，同一档、只建表与索引
//! （`IF NOT EXISTS`），不改写已有行，可重复执行。
//!
//! - `issue_ext_item`：全量拉取的快照，主键 `(platform, target, external_id)`；列按 §A2 表，另加
//!   `locator_json`（决策 2A：写操作要的定位字段，键只能是规格 `map.locator` 声明的键）。
//! - `issue_ext_decision`：外部审批决定的记录（§A2，列照抄；执行在 P6）。P6 补一列
//!   `content_hash`（决定时快照的内容指纹）和唯一索引 `(platform, target, external_id,
//!   content_hash)`：同一条审批的同一版内容只允许一个决定（§5.4）。补列先查列再加、索引
//!   `IF NOT EXISTS`，所以已经是 v12 的库重跑这一档也会补上，不升版本号。P6 之前这张表
//!   没有写入方，不存在会撞唯一索引的旧行。
//! - `issue_ext_audit_outbox`：外部操作审计的本机上传队列（§A6，列照抄；上传在 P11）。
//! - `issue_ext_audit_context`（P11，§A6.1）：Agent 上下文包的本机状态，一个 `client_ref` 一行，包本身
//!   在 `<user_root>/audit-context/<client_ref>.gz`。只建表与索引（`IF NOT EXISTS`），已是 v12 的库
//!   每次开库重跑这一档时补上，不升版本号。
//!
//! 降级不能直接回滚：旧版拒绝打开 v12 的库，只能靠升级快照回退（见 `docs/data-lifecycle.md`）。

use rusqlite::Transaction;

const DECISION_TABLE: &str = "issue_ext_decision";
const DECISION_HASH_COLUMN: &str = "content_hash";

fn has_column(tx: &Transaction, table: &str, column: &str) -> rusqlite::Result<bool> {
    tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
        [table, column],
        |row| row.get(0),
    )
}

/// P6：决定行的内容指纹列和「一条审批一个决定」的唯一索引；可重复执行。
fn ensure_decision_hash(tx: &Transaction) -> rusqlite::Result<()> {
    if !has_column(tx, DECISION_TABLE, DECISION_HASH_COLUMN)? {
        tx.execute_batch(
            "ALTER TABLE issue_ext_decision ADD COLUMN content_hash TEXT NOT NULL DEFAULT ''",
        )?;
    }
    tx.execute_batch(
        "CREATE UNIQUE INDEX IF NOT EXISTS ux_issue_ext_decision_item
             ON issue_ext_decision (platform, target, external_id, content_hash);",
    )
}

/// P11：上下文包的本机状态表；可重复执行。
fn ensure_context_table(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS issue_ext_audit_context (
             client_ref       TEXT PRIMARY KEY,
             user_uuid        TEXT NOT NULL,
             company_uuid     TEXT NOT NULL,
             thread_key       TEXT NOT NULL,
             upto_segment     INTEGER NOT NULL DEFAULT 0,
             last_message_id  TEXT,
             state            TEXT NOT NULL,
             bytes            INTEGER NOT NULL DEFAULT 0,
             attempts         INTEGER NOT NULL DEFAULT 0,
             next_at          INTEGER NOT NULL,
             last_error_code  TEXT,
             strict           INTEGER NOT NULL DEFAULT 0,
             created_at       INTEGER NOT NULL,
             updated_at       INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_issue_ext_audit_context_due
             ON issue_ext_audit_context (state, next_at);
         CREATE INDEX IF NOT EXISTS idx_issue_ext_audit_context_thread
             ON issue_ext_audit_context (thread_key, created_at);",
    )
}

pub fn migrate_v11_to_v12(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS issue_ext_item (
             platform      TEXT NOT NULL,
             target        TEXT NOT NULL,
             external_id   TEXT NOT NULL,
             kind          TEXT NOT NULL,
             raw_status    TEXT NOT NULL,
             status        TEXT NOT NULL,
             content_hash  TEXT NOT NULL,
             url           TEXT,
             updated_at    INTEGER,
             due_at        INTEGER,
             decidable     INTEGER NOT NULL DEFAULT 0,
             last_seen_at  INTEGER NOT NULL,
             intake_id     TEXT,
             issue_id      TEXT,
             locator_json  TEXT NOT NULL DEFAULT '{}',
             PRIMARY KEY (platform, target, external_id)
         );
         CREATE INDEX IF NOT EXISTS idx_issue_ext_item_intake ON issue_ext_item (intake_id);
         CREATE INDEX IF NOT EXISTS idx_issue_ext_item_issue ON issue_ext_item (issue_id);
         CREATE TABLE IF NOT EXISTS issue_ext_decision (
             id               TEXT PRIMARY KEY,
             platform         TEXT NOT NULL,
             target           TEXT NOT NULL,
             external_id      TEXT NOT NULL,
             intake_id        TEXT,
             issue_id         TEXT,
             decision         TEXT NOT NULL,
             reason           TEXT,
             idem_key         TEXT NOT NULL UNIQUE,
             state            TEXT NOT NULL,
             attempts         INTEGER NOT NULL DEFAULT 0,
             next_attempt_at  INTEGER NOT NULL,
             last_error_code  TEXT,
             confirmed_at     INTEGER,
             created_at       INTEGER NOT NULL,
             updated_at       INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_issue_ext_decision_due
             ON issue_ext_decision (state, next_attempt_at);
         CREATE TABLE IF NOT EXISTS issue_ext_audit_outbox (
             client_ref       TEXT PRIMARY KEY,
             issue_id         TEXT,
             user_uuid        TEXT NOT NULL,
             company_uuid     TEXT NOT NULL,
             payload_json     TEXT NOT NULL,
             attempts         INTEGER NOT NULL DEFAULT 0,
             next_at          INTEGER NOT NULL,
             uploaded_at      INTEGER,
             last_error_code  TEXT,
             created_at       INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_issue_ext_audit_outbox_due
             ON issue_ext_audit_outbox (uploaded_at, next_at);",
    )?;
    ensure_decision_hash(tx)?;
    ensure_context_table(tx)
}
