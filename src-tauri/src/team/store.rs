//! Agent Team 角色库与团队定义的持久化：每用户一份独立的 `team.db`，不进 `user.db`。
//!
//! 独立成库与 `focus.db` 同理：旧版应用不认识这个文件，原样留着，不会因为它拒绝打开 `user.db`。
//!
//! - `team_role`：角色库。工具白名单与外观以 JSON 存，宿主读写时整体校验。
//! - `team`：团队定义，含负责人与预算；v3 起不再有能力上限。
//! - `team_member`：团队成员与工位顺序；角色删除前必须没有团队引用（外键兜底）。
//! - `team_conversation`（v2）：办公室对话属于哪个团队。
//! - v4：角色工具白名单换成 Agent Lite 的工具名。
//! - v5：去掉角色的长期记忆与对话记录工具。
//! - v6：`team_role_memory` 角色自己的记忆；`team_workspace_change` 办公室换项目的记录。
//! - v7：`team_conversation_seen` 负责人已知的换项目次数。
//! - v8：`team_task` 办公室的任务卡片。
//! - v9：`team_role_experience` 角色从验收通过的任务里积累的经验。
//!
//! 迁移只追加，逐档实现见 `migrations.rs`。

use super::codes::TeamError;
use super::constants::{PRESET_SEED_KEY, TEAM_DB_FILE};
use super::model::TeamCapability;
use rusqlite::{params, Connection, TransactionBehavior};
use std::path::Path;

pub use super::migrations::migrate;

pub fn open(user_root: &Path) -> Result<Connection, String> {
    let mut conn = Connection::open(user_root.join(TEAM_DB_FILE))
        .map_err(|e| format!("打开团队库失败：{e}"))?;
    conn.busy_timeout(crate::storage::db::busy::SQLITE_BUSY_TIMEOUT)
        .map_err(|e| format!("设置团队库等待失败：{e}"))?;
    conn.pragma_update(None, "foreign_keys", true)
        .map_err(|e| format!("开启团队库外键失败：{e}"))?;
    migrate(&mut conn)?;
    Ok(conn)
}

/// 认领一次「给新库补预设团队」：只有第一次认领、且库里还没有任何角色与团队时返回 `true`。
///
/// 判断与记标记在同一个 IMMEDIATE 事务里，多个窗口同时加载也只有一个拿到 `true`；
/// 认领过之后用户删光角色也不会再补。已有数据的老库第一次认领记为 skipped。
pub fn claim_preset_seed(conn: &mut Connection) -> rusqlite::Result<bool> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let claimed: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM app_meta WHERE key = ?1)",
        [PRESET_SEED_KEY],
        |row| row.get(0),
    )?;
    if claimed {
        return Ok(false);
    }
    let empty: bool = tx.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM team_role) AND NOT EXISTS(SELECT 1 FROM team)",
        [],
        |row| row.get(0),
    )?;
    tx.execute(
        "INSERT INTO app_meta (key, value) VALUES (?1, ?2)",
        params![PRESET_SEED_KEY, if empty { "seeded" } else { "skipped" }],
    )?;
    tx.commit()?;
    Ok(empty)
}

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub fn to_json<T: serde::Serialize>(value: &T) -> Result<String, TeamError> {
    serde_json::to_string(value)
        .map_err(|e| TeamError::new(super::codes::TEAM_STORE_FAILED, format!("序列化失败：{e}")))
}

/// 库里的档位不认识时按 SQLite 转换错误上抛，不悄悄当成只读。
pub fn parse_capability(raw: &str, column: usize) -> rusqlite::Result<TeamCapability> {
    TeamCapability::parse(raw).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(
            column,
            rusqlite::types::Type::Text,
            format!("未知能力档位 {raw}").into(),
        )
    })
}

/// 读出的 JSON 列坏了时按 SQLite 转换错误上抛，不吞成默认值。
pub fn from_json<T: serde::de::DeserializeOwned>(raw: &str, column: usize) -> rusqlite::Result<T> {
    serde_json::from_str(raw).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(column, rusqlite::types::Type::Text, Box::new(e))
    })
}
