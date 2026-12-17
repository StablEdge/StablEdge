//! `issues.db` 的逐档迁移。读版本与全部迁移在同一个 IMMEDIATE 事务里（与 `team.db` 同理），
//! 多个窗口同时打开新库时后来者等前者提交，不会重复迁移。
//!
//! 授权记录、撤回记录、历史与审计四张表只允许追加：触发器在 UPDATE / DELETE 时 `RAISE(ABORT)`，
//! 宿主代码写错了也改不动已经记下的东西。

use super::constants::ISSUES_SCHEMA_VERSION;
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior};

const SCHEMA_KEY: &str = "schema_version";

/// 只追加的表；迁移给每张表装上禁止改、删的触发器。
pub const APPEND_ONLY_TABLES: &[&str] = &[
    "issue_mandate",
    "issue_mandate_revocation",
    "issue_history",
    "issue_audit",
];

/// v2（41-3 外部任务准入）新增的只追加表：准入事件记录与副作用回执。
pub const APPEND_ONLY_TABLES_V2: &[&str] = &["issue_intake_event", "issue_side_effect_receipt"];

fn read_version(conn: &Connection) -> rusqlite::Result<u32> {
    let has_meta: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='app_meta')",
        [],
        |row| row.get(0),
    )?;
    if !has_meta {
        return Ok(0);
    }
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM app_meta WHERE key = ?1",
            [SCHEMA_KEY],
            |row| row.get(0),
        )
        .optional()?;
    Ok(raw.and_then(|value| value.parse().ok()).unwrap_or(0))
}

/// 迁移前读当前版本（只读），供打开时判断要不要先做升级快照。
pub(crate) fn schema_version(conn: &Connection) -> Result<u32, String> {
    read_version(conn).map_err(|e| format!("读取任务库版本失败：{e}"))
}

fn write_version(tx: &Transaction, version: u32) -> rusqlite::Result<()> {
    tx.execute(
        "INSERT OR REPLACE INTO app_meta (key, value) VALUES (?1, ?2)",
        [SCHEMA_KEY, &version.to_string()],
    )?;
    Ok(())
}

pub(super) fn append_only_triggers(tx: &Transaction, table: &str) -> rusqlite::Result<()> {
    tx.execute_batch(&format!(
        "CREATE TRIGGER IF NOT EXISTS trg_{table}_no_update BEFORE UPDATE ON {table}
         BEGIN SELECT RAISE(ABORT, '{table} is append-only'); END;
         CREATE TRIGGER IF NOT EXISTS trg_{table}_no_delete BEFORE DELETE ON {table}
         BEGIN SELECT RAISE(ABORT, '{table} is append-only'); END;"
    ))
}

fn migrate_v0_to_v1(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_meta (
             key   TEXT PRIMARY KEY,
             value TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS issue (
             id                 TEXT PRIMARY KEY,
             title              TEXT NOT NULL,
             description        TEXT NOT NULL,
             acceptance         TEXT NOT NULL,
             priority           INTEGER NOT NULL,
             due_at             INTEGER,
             source             TEXT NOT NULL,
             assignee_kind      TEXT NOT NULL,
             assignee_thread_id TEXT,
             reviewer_kind      TEXT NOT NULL,
             reviewer_thread_id TEXT,
             merge_on_accept    INTEGER NOT NULL,
             accepted           INTEGER NOT NULL DEFAULT 0,
             phase              TEXT NOT NULL,
             activity           TEXT NOT NULL,
             activity_at        INTEGER NOT NULL,
             reply_at           INTEGER,
             question           TEXT,
             escalation_tier    TEXT,
             escalation_detail  TEXT,
             host_restarted     INTEGER NOT NULL DEFAULT 0,
             stopped            INTEGER NOT NULL DEFAULT 0,
             ended_by           TEXT,
             outcome            TEXT,
             end_reason         TEXT,
             ended_at           INTEGER,
             delivered_seq      INTEGER NOT NULL DEFAULT 0,
             created_at         INTEGER NOT NULL,
             updated_at         INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_issue_assignee ON issue (assignee_thread_id, phase);
         CREATE INDEX IF NOT EXISTS idx_issue_reviewer ON issue (reviewer_thread_id, phase);
         CREATE TABLE IF NOT EXISTS issue_link (
             issue_id TEXT NOT NULL REFERENCES issue (id),
             kind     TEXT NOT NULL,
             value    TEXT NOT NULL,
             deleted  INTEGER NOT NULL DEFAULT 0,
             PRIMARY KEY (issue_id, kind, value)
         );
         CREATE INDEX IF NOT EXISTS idx_issue_link_value ON issue_link (kind, value);
         CREATE TABLE IF NOT EXISTS issue_history (
             id       TEXT PRIMARY KEY,
             issue_id TEXT NOT NULL REFERENCES issue (id),
             at       INTEGER NOT NULL,
             actor    TEXT NOT NULL,
             kind     TEXT NOT NULL,
             text     TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_issue_history_issue ON issue_history (issue_id, at);
         CREATE TABLE IF NOT EXISTS issue_delivery (
             seq             INTEGER PRIMARY KEY AUTOINCREMENT,
             issue_id        TEXT NOT NULL REFERENCES issue (id),
             thread_id       TEXT NOT NULL,
             kind            TEXT NOT NULL,
             body            TEXT NOT NULL,
             state           TEXT NOT NULL,
             attempts        INTEGER NOT NULL DEFAULT 0,
             next_attempt_at INTEGER NOT NULL,
             claim_id        TEXT,
             claim_until     INTEGER,
             created_at      INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_issue_delivery_thread
             ON issue_delivery (thread_id, state, seq);
         CREATE TABLE IF NOT EXISTS issue_mandate (
             id             TEXT PRIMARY KEY,
             issue_id       TEXT NOT NULL REFERENCES issue (id),
             actor          TEXT NOT NULL,
             strength       TEXT NOT NULL,
             max_tier       TEXT NOT NULL,
             policy_version TEXT NOT NULL,
             basis_json     TEXT NOT NULL,
             scope_note     TEXT NOT NULL,
             created_at     INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_issue_mandate_issue ON issue_mandate (issue_id, created_at);
         CREATE TABLE IF NOT EXISTS issue_mandate_revocation (
             mandate_id TEXT PRIMARY KEY REFERENCES issue_mandate (id),
             kind       TEXT NOT NULL,
             reason     TEXT NOT NULL,
             at         INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS issue_audit (
             id         TEXT PRIMARY KEY,
             at         INTEGER NOT NULL,
             issue_id   TEXT NOT NULL,
             kind       TEXT NOT NULL,
             mandate_id TEXT,
             tier       TEXT,
             result     TEXT NOT NULL,
             reason     TEXT NOT NULL,
             detail     TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_issue_audit_issue ON issue_audit (issue_id, at);",
    )?;
    for table in APPEND_ONLY_TABLES {
        append_only_triggers(tx, table)?;
    }
    Ok(())
}

/// 41-4 双向同步的表（v2 → v3，排在 41-3 外部准入 v1 → v2 之后），建表语句在 `sync_shared::schema`
/// （Me 档也建，库结构两边一致）。
fn migrate_v2_to_v3(tx: &Transaction) -> rusqlite::Result<()> {
    super::sync_shared::schema::migrate_sync_tables(tx)?;
    for table in super::sync_shared::schema::SYNC_APPEND_ONLY_TABLES {
        append_only_triggers(tx, table)?;
    }
    Ok(())
}

type Step = fn(&Transaction) -> rusqlite::Result<()>;

/// 下标 i 的一档把库从版本 i 迁到 i + 1。v2（41-3）、v3（41-4）、v4（Q98 Agent 新建待办）
/// 都只新建表；v5（待接入的发起人显示名与附言）只给 `issue_intake` 加可空列；v6（任务类型）
/// 给 `issue`、`issue_intake` 各加一列可空的 `type`，先查列再加；v7（回写来源，Q175-D4）给
/// `issue_side_effect` 加种类与任务两列，可重复执行；v8（Q175-D6 同事派任务映射）只新建
/// `issue_colleague_task` 表与索引（`IF NOT EXISTS`），可重复执行；v9（Q272③a）给映射表加可空的
/// `started_at`（先查列再加）；
/// v10（Q242 待办上云）给 `issue` 加六列待办附加信息（`todo_meta`，先查列再加）。都不改写已有行。
/// v11（Q307 每个任务自己选同步平台）只新建 `issue_sync_route`，并按已有映射补路由
/// （`INSERT OR IGNORE`，系统平台不补），不改写已有行，可重复执行；同一档还给 `issue` 加可空的
/// `self_started_at`（Q322 本人开始做，先查列再加、不回填）。
/// v12（0.4.7 P5 外部任务平台）只新建 `issue_ext_item`、`issue_ext_decision`、`issue_ext_audit_outbox`
/// 三张表与索引（`IF NOT EXISTS`），不改写已有行，可重复执行；P6 并进同一档给
/// `issue_ext_decision` 补 `content_hash` 列（先查列再加）与「一条审批一个决定」的唯一索引；P11 并进同一档新建
/// `issue_ext_audit_context`（Agent 上下文包的本机状态）与两个索引（`IF NOT EXISTS`）。
const STEPS: [Step; ISSUES_SCHEMA_VERSION as usize] = [
    migrate_v0_to_v1,
    super::intake::schema::migrate_intake_tables,
    migrate_v2_to_v3,
    super::intake::schema::migrate_agent_intake_table,
    super::intake::schema::migrate_intake_display_columns,
    super::issue_type::migrate_issue_type_columns,
    super::intake::writeback_schema::migrate_side_effect_kind,
    super::colleague::schema::migrate_colleague_task_table,
    super::colleague::schema::migrate_colleague_started_at,
    migrate_v9_to_v10,
    migrate_v10_to_v11,
    super::platform::ext_schema::migrate_v11_to_v12,
];

/// v10：待办附加列；顺带补一次 v9 的 `started_at`（可重复执行）。有的库版本号已是 v9 / v10、
/// 派任务表却缺这一列（分支间来回装过），只看版本号会永远补不上。
fn migrate_v9_to_v10(tx: &Transaction) -> rusqlite::Result<()> {
    super::colleague::schema::migrate_colleague_started_at(tx)?;
    super::todo_meta::migrate_todo_meta_columns(tx)
}

/// v11：同步路由表；Q322 的 `issue.self_started_at` 并进这一档（不另升 v12）。
/// 团队版建表后按已有映射回填；Me 档没有同步，只建表。
fn migrate_v10_to_v11(tx: &Transaction) -> rusqlite::Result<()> {
    #[cfg(not(feature = "me"))]
    super::sync::routes::migrate_sync_route_table(tx)?;
    #[cfg(feature = "me")]
    super::sync_shared::schema::create_sync_route_table(tx)?;
    super::self_start::migrate_self_started_column(tx)
}

/// 迁移到当前版本。库比本程序新时拒绝，不碰任何数据。
pub fn migrate(conn: &mut Connection) -> Result<(), String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("锁定任务库失败：{e}"))?;
    let current = read_version(&tx).map_err(|e| format!("读取任务库版本失败：{e}"))?;
    if current > ISSUES_SCHEMA_VERSION {
        return Err(format!(
            "任务库版本 {current} 比本程序支持的 {ISSUES_SCHEMA_VERSION} 新，请升级应用"
        ));
    }
    if current == ISSUES_SCHEMA_VERSION {
        // 已是末档也兜底补 `started_at` 与 `self_started_at`（缺列才加，已有时不写库）：
        // Q322 之前已升到 v11 的库没有后者。v12 的三张表同理兜底（`IF NOT EXISTS`），
        // P6 的决定行 `content_hash` 列与唯一索引、P11 的 `issue_ext_audit_context` 也靠这里补到早先
        // 就升到 v12 的库。
        super::colleague::schema::migrate_colleague_started_at(&tx)
            .and_then(|()| super::self_start::migrate_self_started_column(&tx))
            .and_then(|()| super::platform::ext_schema::migrate_v11_to_v12(&tx))
            .map_err(|e| format!("任务库迁移失败：{e}"))?;
        return tx.commit().map_err(|e| format!("任务库迁移失败：{e}"));
    }
    for (index, step) in STEPS.iter().enumerate().skip(current as usize) {
        step(&tx)
            .and_then(|()| write_version(&tx, index as u32 + 1))
            .map_err(|e| format!("任务库迁移失败：{e}"))?;
    }
    tx.commit().map_err(|e| format!("任务库迁移失败：{e}"))
}
