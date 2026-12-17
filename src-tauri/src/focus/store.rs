//! 专注设定与工作要求版本的持久化：每用户一份独立的 `focus.db`，不进 `user.db`。
//!
//! 独立成库是为了回退安全：`user.db` 升版本后旧版应用会拒绝打开整库，专注这块数据
//! 不值得冒这个险；旧版应用不认识 `focus.db`，原样留着即可。
//!
//! - `focus_config`：每个对话一行（草稿对话用 `__draft__`），存选好的画面与屏蔽设置
//!   （`config_json`，前端格式，宿主不解析）和输入框里还没开始专注的工作要求草稿。
//! - `focus_prompt_version`：每次开始专注时用的工作要求与当时的画面，跨对话可选用。
//!   与该对话最近一版完全相同时不新增。
//!
//! 迁移只追加：每一档的建表与 `app_meta.schema_version` 写在同一个事务里。

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::path::Path;

pub const FOCUS_DB_FILE: &str = "focus.db";
pub const FOCUS_SCHEMA_VERSION: u32 = 1;
/// `config_json` 与工作要求的长度上限（字节）。工作要求本身限 8000 字，留足余量。
pub const MAX_TEXT_BYTES: usize = 256 * 1024;
/// 列表最多返回这么多行；更早的仍在库里。
pub const LIST_LIMIT: u32 = 500;

const SCHEMA_KEY: &str = "schema_version";

/// 一个对话的专注设定。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FocusConfigRecord {
    pub thread_key: String,
    pub config_json: String,
    pub draft_prompt: String,
    pub updated_at: i64,
}

/// 一版工作要求。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FocusPromptVersion {
    pub id: String,
    pub thread_key: String,
    pub prompt: String,
    pub config_json: String,
    pub created_at: i64,
}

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

fn migrate_v0_to_v1(conn: &mut Connection) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_meta (
             key   TEXT PRIMARY KEY,
             value TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS focus_config (
             thread_key   TEXT PRIMARY KEY,
             config_json  TEXT NOT NULL,
             draft_prompt TEXT NOT NULL DEFAULT '',
             updated_at   INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS focus_prompt_version (
             id          TEXT PRIMARY KEY,
             thread_key  TEXT NOT NULL,
             prompt      TEXT NOT NULL,
             config_json TEXT NOT NULL,
             created_at  INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_focus_prompt_version_thread
             ON focus_prompt_version (thread_key, created_at DESC);",
    )?;
    tx.execute(
        "INSERT OR REPLACE INTO app_meta (key, value) VALUES (?1, '1')",
        [SCHEMA_KEY],
    )?;
    tx.commit()
}

/// 迁移到当前版本。库比本程序新时拒绝，不碰任何数据。
pub fn migrate(conn: &mut Connection) -> Result<(), String> {
    let current = read_version(conn).map_err(|e| format!("读取专注库版本失败：{e}"))?;
    if current > FOCUS_SCHEMA_VERSION {
        return Err(format!(
            "专注库版本 {current} 比本程序支持的 {FOCUS_SCHEMA_VERSION} 新，请升级应用"
        ));
    }
    if current < 1 {
        migrate_v0_to_v1(conn).map_err(|e| format!("专注库迁移失败：{e}"))?;
    }
    Ok(())
}

pub fn open(user_root: &Path) -> Result<Connection, String> {
    let mut conn = Connection::open(user_root.join(FOCUS_DB_FILE))
        .map_err(|e| format!("打开专注库失败：{e}"))?;
    conn.busy_timeout(crate::storage::db::busy::SQLITE_BUSY_TIMEOUT)
        .map_err(|e| format!("设置专注库等待失败：{e}"))?;
    migrate(&mut conn)?;
    Ok(conn)
}

fn check_len(label: &str, value: &str) -> Result<(), String> {
    if value.len() > MAX_TEXT_BYTES {
        return Err(format!("{label}过长（{} 字节）", value.len()));
    }
    Ok(())
}

fn check_key(thread_key: &str) -> Result<(), String> {
    if thread_key.is_empty() || thread_key.len() > 200 {
        return Err("对话标识无效".to_owned());
    }
    Ok(())
}

pub fn list_configs(conn: &Connection) -> rusqlite::Result<Vec<FocusConfigRecord>> {
    let mut stmt = conn.prepare(
        "SELECT thread_key, config_json, draft_prompt, updated_at FROM focus_config
         ORDER BY updated_at DESC LIMIT ?1",
    )?;
    let rows = stmt.query_map([LIST_LIMIT], |row| {
        Ok(FocusConfigRecord {
            thread_key: row.get(0)?,
            config_json: row.get(1)?,
            draft_prompt: row.get(2)?,
            updated_at: row.get(3)?,
        })
    })?;
    rows.collect()
}

pub fn put_config(
    conn: &Connection,
    thread_key: &str,
    config_json: &str,
    draft_prompt: &str,
    now: i64,
) -> Result<(), String> {
    check_key(thread_key)?;
    check_len("画面设定", config_json)?;
    check_len("工作要求草稿", draft_prompt)?;
    conn.execute(
        "INSERT INTO focus_config (thread_key, config_json, draft_prompt, updated_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(thread_key) DO UPDATE SET
             config_json = excluded.config_json,
             draft_prompt = excluded.draft_prompt,
             updated_at = excluded.updated_at",
        params![thread_key, config_json, draft_prompt, now],
    )
    .map_err(|e| format!("保存专注设定失败：{e}"))?;
    Ok(())
}

/// 草稿对话首次发送后变成真实对话：设定与它名下的版本一起改挂到新对话。
/// 目标已有设定时保留目标的，只丢掉草稿那行。
pub fn move_thread(conn: &mut Connection, from: &str, to: &str, now: i64) -> Result<(), String> {
    check_key(from)?;
    check_key(to)?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("改挂专注设定失败：{e}"))?;
    let run = || -> rusqlite::Result<()> {
        tx.execute(
            "INSERT OR IGNORE INTO focus_config (thread_key, config_json, draft_prompt, updated_at)
             SELECT ?2, config_json, draft_prompt, ?3 FROM focus_config WHERE thread_key = ?1",
            params![from, to, now],
        )?;
        tx.execute("DELETE FROM focus_config WHERE thread_key = ?1", [from])?;
        tx.execute(
            "UPDATE focus_prompt_version SET thread_key = ?2 WHERE thread_key = ?1",
            params![from, to],
        )?;
        Ok(())
    };
    run().map_err(|e| format!("改挂专注设定失败：{e}"))?;
    tx.commit().map_err(|e| format!("改挂专注设定失败：{e}"))
}

/// 记一版；与该对话最近一版的工作要求和画面都相同时返回 `None`。
pub fn record_version(
    conn: &Connection,
    thread_key: &str,
    prompt: &str,
    config_json: &str,
    now: i64,
) -> Result<Option<FocusPromptVersion>, String> {
    check_key(thread_key)?;
    check_len("工作要求", prompt)?;
    check_len("画面设定", config_json)?;
    let latest: Option<(String, String)> = conn
        .query_row(
            "SELECT prompt, config_json FROM focus_prompt_version
             WHERE thread_key = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1",
            [thread_key],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|e| format!("读取工作要求版本失败：{e}"))?;
    if latest.is_some_and(|(p, c)| p == prompt && c == config_json) {
        return Ok(None);
    }
    let version = FocusPromptVersion {
        id: uuid::Uuid::new_v4().to_string(),
        thread_key: thread_key.to_owned(),
        prompt: prompt.to_owned(),
        config_json: config_json.to_owned(),
        created_at: now,
    };
    conn.execute(
        "INSERT INTO focus_prompt_version (id, thread_key, prompt, config_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            version.id,
            version.thread_key,
            version.prompt,
            version.config_json,
            version.created_at
        ],
    )
    .map_err(|e| format!("保存工作要求版本失败：{e}"))?;
    Ok(Some(version))
}

/// 所有对话的版本，新的在前。
pub fn list_versions(conn: &Connection) -> rusqlite::Result<Vec<FocusPromptVersion>> {
    let mut stmt = conn.prepare(
        "SELECT id, thread_key, prompt, config_json, created_at FROM focus_prompt_version
         ORDER BY created_at DESC, rowid DESC LIMIT ?1",
    )?;
    let rows = stmt.query_map([LIST_LIMIT], |row| {
        Ok(FocusPromptVersion {
            id: row.get(0)?,
            thread_key: row.get(1)?,
            prompt: row.get(2)?,
            config_json: row.get(3)?,
            created_at: row.get(4)?,
        })
    })?;
    rows.collect()
}

pub fn delete_version(conn: &Connection, id: &str) -> rusqlite::Result<bool> {
    Ok(conn.execute("DELETE FROM focus_prompt_version WHERE id = ?1", [id])? > 0)
}

#[cfg(test)]
#[path = "store/tests.rs"]
mod tests;
