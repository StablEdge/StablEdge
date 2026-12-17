//! `team.db` 的逐档迁移。
//!
//! 版本已是最新时只读一次就返回，不拿写锁。需要迁移时，锁内复核版本与全部迁移在同一个
//! IMMEDIATE 事务里：多个窗口（或开发态 StrictMode 的重复加载）同时打开新库时，后来者会等
//! 前者提交后再读到新版本，不会把已迁移的库从头再迁一遍——
//! 那样 v1 会把版本号写回 1，接着 v3 删一个已经删掉的列，库就永久卡在 v2。
//!
//! 每一档也按「已经做过就跳过」写，已经卡住的旧库再打开时能自愈。

use super::constants::{LEGACY_TOOL_IDS, RETIRED_TOOL_IDS, TEAM_SCHEMA_VERSION};
use super::store::from_json;
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior};

const SCHEMA_KEY: &str = "schema_version";
const DROPPED_TEAM_CAP_COLUMN: &str = "max_capability";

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

fn write_version(tx: &Transaction, version: u32) -> rusqlite::Result<()> {
    tx.execute(
        "INSERT OR REPLACE INTO app_meta (key, value) VALUES (?1, ?2)",
        [SCHEMA_KEY, &version.to_string()],
    )?;
    Ok(())
}

fn has_column(tx: &Transaction, table: &str, column: &str) -> rusqlite::Result<bool> {
    tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
        [table, column],
        |row| row.get(0),
    )
}

fn migrate_v0_to_v1(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_meta (
             key   TEXT PRIMARY KEY,
             value TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS team_role (
             id              TEXT PRIMARY KEY,
             name            TEXT NOT NULL,
             description     TEXT NOT NULL,
             capability      TEXT NOT NULL,
             model           TEXT,
             tools_json      TEXT NOT NULL,
             role_prompt     TEXT NOT NULL,
             appearance_json TEXT NOT NULL,
             created_at      INTEGER NOT NULL,
             updated_at      INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS team (
             id             TEXT PRIMARY KEY,
             name           TEXT NOT NULL,
             description    TEXT NOT NULL,
             lead_role_id   TEXT NOT NULL REFERENCES team_role (id),
             budget_tokens  INTEGER NOT NULL,
             max_capability TEXT NOT NULL,
             allow_recruit  INTEGER NOT NULL,
             created_at     INTEGER NOT NULL,
             updated_at     INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS team_member (
             team_id  TEXT NOT NULL REFERENCES team (id) ON DELETE CASCADE,
             role_id  TEXT NOT NULL REFERENCES team_role (id),
             position INTEGER NOT NULL,
             PRIMARY KEY (team_id, role_id)
         );
         CREATE INDEX IF NOT EXISTS idx_team_member_role ON team_member (role_id);
         CREATE INDEX IF NOT EXISTS idx_team_lead_role ON team (lead_role_id);",
    )
}

/// v2：办公室对话与团队的绑定。对话本身是 `user.db` 里的隐藏 thread，这里只记归属；
/// 团队还有对话时不让删（外键兜底），免得对话丢了团队。
fn migrate_v1_to_v2(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS team_conversation (
             thread_id  TEXT PRIMARY KEY,
             team_id    TEXT NOT NULL REFERENCES team (id),
             created_at INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_team_conversation_team
             ON team_conversation (team_id, created_at);",
    )
}

/// v3：去掉团队的能力上限，档位只由角色决定。列已经不在时跳过（自愈卡在 v2 的库）。
fn migrate_v2_to_v3(tx: &Transaction) -> rusqlite::Result<()> {
    if has_column(tx, "team", DROPPED_TEAM_CAP_COLUMN)? {
        tx.execute_batch("ALTER TABLE team DROP COLUMN max_capability;")?;
    }
    Ok(())
}

/// 已存工具白名单里的旧 id 换成现在的工具名，去重后保持原顺序。
fn upgrade_tool_ids(tools: Vec<String>) -> Vec<String> {
    let mut upgraded: Vec<String> = Vec::new();
    for tool in tools {
        let name = LEGACY_TOOL_IDS
            .iter()
            .find(|(legacy, _)| *legacy == tool)
            .map_or(tool.as_str(), |(_, current)| current)
            .to_owned();
        if !upgraded.contains(&name) {
            upgraded.push(name);
        }
    }
    upgraded
}

fn drop_retired_tools(tools: Vec<String>) -> Vec<String> {
    tools
        .into_iter()
        .filter(|tool| !RETIRED_TOOL_IDS.contains(&tool.as_str()))
        .collect()
}

/// 逐个角色改写工具白名单。
fn rewrite_role_tools(
    tx: &Transaction,
    rewrite: fn(Vec<String>) -> Vec<String>,
) -> rusqlite::Result<()> {
    let rows: Vec<(String, String)> = {
        let mut stmt = tx.prepare("SELECT id, tools_json FROM team_role")?;
        let mapped = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        mapped.collect::<rusqlite::Result<_>>()?
    };
    for (id, raw) in rows {
        let tools: Vec<String> = from_json(&raw, 1)?;
        let rewritten = serde_json::to_string(&rewrite(tools))
            .map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))?;
        tx.execute(
            "UPDATE team_role SET tools_json = ?1 WHERE id = ?2",
            [&rewritten, &id],
        )?;
    }
    Ok(())
}

/// v4：角色工具从细粒度 id 换成 Agent Lite 的工具名。
fn migrate_v3_to_v4(tx: &Transaction) -> rusqlite::Result<()> {
    rewrite_role_tools(tx, upgrade_tool_ids)
}

/// v5：角色不再能拿用户的长期记忆与对话记录。
fn migrate_v4_to_v5(tx: &Transaction) -> rusqlite::Result<()> {
    rewrite_role_tools(tx, drop_retired_tools)
}

/// v6：角色自己的长期记忆（随角色删除），以及办公室换项目的记录（随对话解绑删除）。
fn migrate_v5_to_v6(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS team_role_memory (
             id         TEXT PRIMARY KEY,
             role_id    TEXT NOT NULL REFERENCES team_role (id) ON DELETE CASCADE,
             text       TEXT NOT NULL,
             tags_json  TEXT NOT NULL,
             revision   INTEGER NOT NULL,
             created_at INTEGER NOT NULL,
             updated_at INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_team_role_memory_role
             ON team_role_memory (role_id, created_at);
         CREATE TABLE IF NOT EXISTS team_workspace_change (
             thread_id  TEXT NOT NULL REFERENCES team_conversation (thread_id) ON DELETE CASCADE,
             from_uuid  TEXT,
             to_uuid    TEXT,
             changed_at INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_team_workspace_change_thread
             ON team_workspace_change (thread_id, changed_at);",
    )
}

/// v7：负责人已经知道这间办公室换过几次项目，切换后的第一轮据此给他一次说明。
fn migrate_v6_to_v7(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS team_conversation_seen (
             thread_id       TEXT PRIMARY KEY
                             REFERENCES team_conversation (thread_id) ON DELETE CASCADE,
             workspace_epoch INTEGER NOT NULL
         );",
    )
}

/// v8：任务卡片，随对话解绑删除。
fn migrate_v7_to_v8(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS team_task (
             id            TEXT PRIMARY KEY,
             thread_id     TEXT NOT NULL
                               REFERENCES team_conversation (thread_id) ON DELETE CASCADE,
             member_id     TEXT NOT NULL,
             title         TEXT NOT NULL,
             detail        TEXT NOT NULL,
             status        TEXT NOT NULL,
             ticked        INTEGER NOT NULL,
             result        TEXT NOT NULL,
             files_json    TEXT NOT NULL,
             reject_reason TEXT NOT NULL,
             progress_json TEXT NOT NULL,
             attempt       INTEGER NOT NULL,
             worker_id     TEXT NOT NULL,
             created_at    INTEGER NOT NULL,
             updated_at    INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_team_task_thread ON team_task (thread_id, created_at);",
    )
}

/// v9：角色经验，随角色删除。
fn migrate_v8_to_v9(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS team_role_experience (
             id            TEXT PRIMARY KEY,
             role_id       TEXT NOT NULL REFERENCES team_role (id) ON DELETE CASCADE,
             title         TEXT NOT NULL,
             body          TEXT NOT NULL,
             keywords_json TEXT NOT NULL,
             hits          INTEGER NOT NULL,
             verified      INTEGER NOT NULL,
             created_at    INTEGER NOT NULL,
             updated_at    INTEGER NOT NULL,
             last_used_at  INTEGER
         );
         CREATE INDEX IF NOT EXISTS idx_team_role_experience_role
             ON team_role_experience (role_id, updated_at);",
    )
}

type Step = fn(&Transaction) -> rusqlite::Result<()>;

/// 下标 i 的一档把库从版本 i 迁到 i + 1。
const STEPS: [Step; TEAM_SCHEMA_VERSION as usize] = [
    migrate_v0_to_v1,
    migrate_v1_to_v2,
    migrate_v2_to_v3,
    migrate_v3_to_v4,
    migrate_v4_to_v5,
    migrate_v5_to_v6,
    migrate_v6_to_v7,
    migrate_v7_to_v8,
    migrate_v8_to_v9,
];

/// 版本是否已经是最新；比本程序新时报错。
fn is_current(version: u32) -> Result<bool, String> {
    if version > TEAM_SCHEMA_VERSION {
        return Err(format!(
            "团队库版本 {version} 比本程序支持的 {TEAM_SCHEMA_VERSION} 新，请升级应用"
        ));
    }
    Ok(version == TEAM_SCHEMA_VERSION)
}

/// 迁移到当前版本。库比本程序新时拒绝，不碰任何数据。
///
/// 每次打开 team.db 都会调用：先不加锁读一次版本，已经是最新（绝大多数情况）就直接返回，
/// 不拿写锁、不和别的窗口抢锁；只有确实要迁移时才开 IMMEDIATE，并在锁内再读一次版本——
/// 两次读之间别的窗口可能已经迁完，以锁内读到的为准。
pub fn migrate(conn: &mut Connection) -> Result<(), String> {
    let observed = read_version(conn).map_err(|e| format!("读取团队库版本失败：{e}"))?;
    if is_current(observed)? {
        return Ok(());
    }
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("锁定团队库失败：{e}"))?;
    let current = read_version(&tx).map_err(|e| format!("读取团队库版本失败：{e}"))?;
    if is_current(current)? {
        return Ok(());
    }
    for (index, step) in STEPS.iter().enumerate().skip(current as usize) {
        step(&tx)
            .and_then(|()| write_version(&tx, index as u32 + 1))
            .map_err(|e| format!("团队库迁移失败：{e}"))?;
    }
    tx.commit().map_err(|e| format!("团队库迁移失败：{e}"))
}
