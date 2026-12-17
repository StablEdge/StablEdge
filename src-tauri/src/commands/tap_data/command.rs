//! tap 主页配置与浏览历史/统计的 Tauri command（只在 GUI 宿主编译）。
//!
//! 从 `commands/tap_data.rs` 原样移出；DB 打开、schema 迁移与版本常量仍在上层模块。

use super::{codes, history_conn, now_ms, stats_conn, tap_conn, TAP_CONFIG_KEY};
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::scope_guard::account_write_guard_sync;
use crate::state::{AccountScopeToken, AppState};
use rusqlite::params;
use tauri::State;

#[tauri::command]
#[specta::specta]
pub fn tap_config_get(state: State<'_, AppState>) -> CommandResult<String> {
    let conn = tap_conn(&state.user_root())?;
    conn.query_row(
        "SELECT value FROM tap_config WHERE key = ?1",
        params![TAP_CONFIG_KEY],
        |row| row.get::<_, String>(0),
    )
    .map_err(|e| SerializableError::new(codes::QUERY_FAILED, format!("读取 tap 配置失败: {e}")))
}

#[tauri::command]
#[specta::specta]
pub fn tap_config_save(
    state: State<'_, AppState>,
    config_json: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = account_write_guard_sync(&state, &scope_token, "tap_config_save")?;
    let conn = tap_conn(&state.user_root())?;
    conn.execute(
        "INSERT OR REPLACE INTO tap_config (key, value, updated_at) VALUES (?1, ?2, ?3)",
        params![TAP_CONFIG_KEY, config_json, now_ms()],
    )
    .map_err(|e| SerializableError::new(codes::WRITE_FAILED, format!("保存 tap 配置失败: {e}")))?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn browser_history_list(state: State<'_, AppState>, limit: i64) -> CommandResult<String> {
    let conn = history_conn(&state.user_root())?;
    let max = limit.clamp(1, 5000);
    let mut stmt = conn
        .prepare("SELECT url, title, last_visited FROM browser_history ORDER BY last_visited DESC LIMIT ?1")
        .map_err(|e| SerializableError::new(codes::QUERY_FAILED, format!("准备浏览历史查询失败: {e}")))?;
    let rows = stmt
        .query_map(params![max], |row| {
            Ok(serde_json::json!({
                "url": row.get::<_, String>(0)?,
                "title": row.get::<_, String>(1)?,
                "ts": row.get::<_, i64>(2)?,
            }))
        })
        .map_err(|e| {
            SerializableError::new(codes::QUERY_FAILED, format!("查询浏览历史失败: {e}"))
        })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|e| {
            SerializableError::new(codes::QUERY_FAILED, format!("读取浏览历史行失败: {e}"))
        })?);
    }
    serde_json::to_string(&out).map_err(|e| {
        SerializableError::new(codes::QUERY_FAILED, format!("序列化浏览历史失败: {e}"))
    })
}

#[tauri::command]
#[specta::specta]
pub fn browser_history_record(
    state: State<'_, AppState>,
    url: String,
    title: String,
    ts: i64,
    typed: Option<bool>,
) -> CommandResult<()> {
    let typed_hit = typed.unwrap_or(false);
    let history = history_conn(&state.user_root())?;
    history
        .execute(
            "INSERT INTO browser_history (url, title, last_visited)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(url) DO UPDATE SET
               title = excluded.title,
               last_visited = excluded.last_visited",
            params![url, title, ts],
        )
        .map_err(|e| {
            SerializableError::new(codes::WRITE_FAILED, format!("写入浏览历史失败: {e}"))
        })?;

    let stats = stats_conn(&state.user_root())?;
    if typed_hit {
        stats
            .execute(
                "INSERT INTO browser_visit_stats (url, title, visit_count, last_visited, typed_count)
                 VALUES (?1, ?2, 1, ?3, 1)
                 ON CONFLICT(url) DO UPDATE SET
                   title = excluded.title,
                   visit_count = visit_count + 1,
                   last_visited = excluded.last_visited,
                   typed_count = typed_count + 1",
                params![url, title, ts],
            )
            .map_err(|e| {
                SerializableError::new(codes::WRITE_FAILED, format!("写入浏览统计失败: {e}"))
            })?;
    } else {
        stats
            .execute(
                "INSERT INTO browser_visit_stats (url, title, visit_count, last_visited, typed_count)
                 VALUES (?1, ?2, 1, ?3, 0)
                 ON CONFLICT(url) DO UPDATE SET
                   title = excluded.title,
                   visit_count = visit_count + 1,
                   last_visited = excluded.last_visited",
                params![url, title, ts],
            )
            .map_err(|e| {
                SerializableError::new(codes::WRITE_FAILED, format!("写入浏览统计失败: {e}"))
            })?;
    }
    Ok(())
}

/// 清空浏览历史（`browser_history.db`）与访问统计（`browser_stats.db`）。
///
/// 历史修复：早期实现只清 `browser_history`，遗漏 `browser_visit_stats`——
/// 用户点"清空历史"后，主页"常去网站"仍按旧统计排序，被感知为"清除不干净"。
/// 两张表同属"浏览历史"语义（统计表本质是历史的聚合视图），必须同一按钮
/// 一并清空；"清除缓存/Cookie"是独立维度，见 `commands::browser_data_clear`。
#[tauri::command]
#[specta::specta]
pub fn browser_history_clear(
    state: State<'_, AppState>,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = account_write_guard_sync(&state, &scope_token, "browser_history_clear")?;
    let history = history_conn(&state.user_root())?;
    history
        .execute("DELETE FROM browser_history", [])
        .map_err(|e| {
            SerializableError::new(codes::WRITE_FAILED, format!("清空浏览历史失败: {e}"))
        })?;
    let stats = stats_conn(&state.user_root())?;
    stats
        .execute("DELETE FROM browser_visit_stats", [])
        .map_err(|e| {
            SerializableError::new(codes::WRITE_FAILED, format!("清空浏览统计失败: {e}"))
        })?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn browser_visit_stats_list(state: State<'_, AppState>, limit: i64) -> CommandResult<String> {
    let conn = stats_conn(&state.user_root())?;
    let max = limit.clamp(1, 5000);
    let mut stmt = conn
        .prepare(
            "SELECT url, title, visit_count, last_visited, typed_count
             FROM browser_visit_stats
             ORDER BY visit_count DESC, last_visited DESC
             LIMIT ?1",
        )
        .map_err(|e| {
            SerializableError::new(codes::QUERY_FAILED, format!("准备浏览统计查询失败: {e}"))
        })?;
    let rows = stmt
        .query_map(params![max], |row| {
            Ok(serde_json::json!({
                "url": row.get::<_, String>(0)?,
                "title": row.get::<_, String>(1)?,
                "visitCount": row.get::<_, i64>(2)?,
                "lastVisited": row.get::<_, i64>(3)?,
                "typedCount": row.get::<_, i64>(4)?,
            }))
        })
        .map_err(|e| {
            SerializableError::new(codes::QUERY_FAILED, format!("查询浏览统计失败: {e}"))
        })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|e| {
            SerializableError::new(codes::QUERY_FAILED, format!("读取浏览统计行失败: {e}"))
        })?);
    }
    serde_json::to_string(&out).map_err(|e| {
        SerializableError::new(codes::QUERY_FAILED, format!("序列化浏览统计失败: {e}"))
    })
}
