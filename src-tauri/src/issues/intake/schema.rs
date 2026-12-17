//! 外部任务准入（41-3）的建表。只新建表，不改写已有行。单独成函数，在
//! `issues::migrations::STEPS` 里是 v1 → v2（41-4 双向同步排在其后，为 v2 → v3）。
//!
//! - `issue_intake`：待接入记录，主键是确定性触发 id，同一触发只落一行（去重的落点）。
//! - `issue_intake_event`：准入事件（入列、研判、observe 下「本来会接入」、接入、拒绝），只追加。
//! - `issue_intake_cursor`：每个来源的轮询游标。
//! - `issue_intake_judging`：同一外部线程的研判租约，保证同时只做一次研判。
//! - `issue_side_effect` / `issue_side_effect_receipt`：回复来源的持久化队列与只追加回执。
//! - `issue_intake_setting`：准入设置（模式、白名单、bot 名单、来源配置），不含任何凭据。
//!
//! v3 → v4（Q98 Agent 新建待办）只新建 `issue_intake_agent`：Agent 建议的描述、验收标准、
//! 紧急程度、截止时间与派发方式，按待接入 id 关联，写入后不再改。来源对话（谁建的）与
//! 负责对话（建议派给谁）分两列。
//!
//! v4 → v5（0.4.5 消息互通 F3/F4）给 `issue_intake` 加两个可空列：`actor_display` 发起人显示名、
//! `note` 发送人附言。只加列，不改写已有行（旧行两列为 NULL）。

use rusqlite::Transaction;

pub fn migrate_intake_tables(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS issue_intake (
             id                 TEXT PRIMARY KEY,
             source             TEXT NOT NULL,
             link               TEXT NOT NULL,
             external_thread_id TEXT NOT NULL,
             comment_id         TEXT NOT NULL,
             external_updated_at INTEGER NOT NULL,
             actor              TEXT NOT NULL,
             actor_is_bot       INTEGER NOT NULL,
             directed           INTEGER NOT NULL,
             strength           TEXT NOT NULL,
             title              TEXT NOT NULL,
             text               TEXT NOT NULL,
             reply_to           TEXT,
             state              TEXT NOT NULL,
             judge_state        TEXT NOT NULL,
             suggestion         TEXT NOT NULL,
             suggested_title    TEXT,
             suggested_scope    TEXT,
             evidence_json      TEXT NOT NULL DEFAULT '[]',
             rules_json         TEXT NOT NULL DEFAULT '[]',
             would_accept       INTEGER NOT NULL DEFAULT 0,
             cap_tier           TEXT NOT NULL,
             issue_id           TEXT,
             decided_by         TEXT,
             decision_reason    TEXT,
             decided_at         INTEGER,
             created_at         INTEGER NOT NULL,
             updated_at         INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_issue_intake_state ON issue_intake (state, created_at);
         CREATE INDEX IF NOT EXISTS idx_issue_intake_judge
             ON issue_intake (judge_state, external_thread_id);
         CREATE INDEX IF NOT EXISTS idx_issue_intake_origin
             ON issue_intake (source, link, comment_id, created_at);
         CREATE TABLE IF NOT EXISTS issue_intake_event (
             id        TEXT PRIMARY KEY,
             intake_id TEXT NOT NULL,
             at        INTEGER NOT NULL,
             kind      TEXT NOT NULL,
             detail    TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_issue_intake_event ON issue_intake_event (intake_id, at);
         CREATE TABLE IF NOT EXISTS issue_intake_cursor (
             source_key TEXT PRIMARY KEY,
             cursor_ms  INTEGER NOT NULL,
             updated_at INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS issue_intake_judging (
             thread_key  TEXT PRIMARY KEY,
             intake_id   TEXT NOT NULL,
             lease_until INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS issue_side_effect (
             id              TEXT PRIMARY KEY,
             intake_id       TEXT NOT NULL,
             source          TEXT NOT NULL,
             target          TEXT NOT NULL,
             body            TEXT NOT NULL,
             state           TEXT NOT NULL,
             attempts        INTEGER NOT NULL DEFAULT 0,
             next_attempt_at INTEGER NOT NULL,
             claim_id        TEXT,
             claim_until     INTEGER,
             last_error      TEXT,
             created_at      INTEGER NOT NULL,
             updated_at      INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_issue_side_effect_due
             ON issue_side_effect (state, next_attempt_at);
         CREATE TABLE IF NOT EXISTS issue_side_effect_receipt (
             id        TEXT PRIMARY KEY,
             effect_id TEXT NOT NULL,
             at        INTEGER NOT NULL,
             outcome   TEXT NOT NULL,
             attempt   INTEGER NOT NULL,
             detail    TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_issue_side_effect_receipt
             ON issue_side_effect_receipt (effect_id, at);
         CREATE TABLE IF NOT EXISTS issue_intake_setting (
             key        TEXT PRIMARY KEY,
             value_json TEXT NOT NULL,
             updated_at INTEGER NOT NULL
         );",
    )?;
    for table in crate::issues::migrations::APPEND_ONLY_TABLES_V2 {
        crate::issues::migrations::append_only_triggers(tx, table)?;
    }
    Ok(())
}

pub fn migrate_agent_intake_table(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS issue_intake_agent (
             intake_id             TEXT PRIMARY KEY,
             origin_thread_id      TEXT NOT NULL,
             origin_workspace_uuid TEXT,
             description           TEXT NOT NULL,
             acceptance            TEXT NOT NULL,
             priority              INTEGER NOT NULL,
             due_at                INTEGER,
             assignee              TEXT NOT NULL,
             assignee_thread_id    TEXT,
             reviewer_kind         TEXT NOT NULL,
             reviewer_thread_id    TEXT,
             created_at            INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_issue_intake_agent_origin
             ON issue_intake_agent (origin_thread_id, created_at);",
    )
}

pub fn migrate_intake_display_columns(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        "ALTER TABLE issue_intake ADD COLUMN actor_display TEXT;
         ALTER TABLE issue_intake ADD COLUMN note TEXT;",
    )
}
