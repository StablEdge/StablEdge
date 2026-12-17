//! `user.db` 存储（docs/mode/手机安全档契约.md §9.1、§9.1′）。
//!
//! 建表用幂等的 `CREATE … IF NOT EXISTS`（[`ensure_tables`]），不占 schema 版本号（§9.5）。
//! 回滚：备份 user.db 后删除这两张表与 `app_meta` 的两个键。
use std::collections::HashMap;
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension, Transaction};

use super::APP_META_KEY_THREAD_SAFETY_REVISION as REVISION_KEY;
use super::{Level, Row, Source, APP_META_KEY_THREAD_SAFETY_IMPORTED};
use crate::storage::db::open_user_db;

/// SQLite 报「表不存在」时的消息片段：这两张表按需建，从没用过本功能的库里没有它们。
const NO_SUCH_TABLE: &str = "no such table";

const DDL: &str = "CREATE TABLE IF NOT EXISTS thread_safety_state (
    thread_id   TEXT PRIMARY KEY,
    enabled     INTEGER NOT NULL,
    source      TEXT    NOT NULL,
    expires_at  INTEGER,
    device_id   TEXT,
    device_name TEXT,
    updated_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS thread_plugin_registry (
    thread_id  TEXT PRIMARY KEY,
    plugin_ids TEXT    NOT NULL,
    updated_at INTEGER NOT NULL
);";

pub fn ensure_tables(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(DDL)
}

pub fn open(root: &Path) -> rusqlite::Result<Connection> {
    let conn = open_user_db(root)?;
    ensure_tables(&conn)?;
    Ok(conn)
}

pub struct Loaded {
    pub revision: u64,
    pub rows: HashMap<String, Row>,
}

pub fn load(root: &Path) -> rusqlite::Result<Loaded> {
    let conn = open(root)?;
    let revision = read_revision(&conn)?;
    let mut statement = conn.prepare(
        "SELECT thread_id, enabled, source, expires_at, device_id, device_name, updated_at
         FROM thread_safety_state",
    )?;
    let rows = statement
        .query_map([], |r| {
            let source: String = r.get(2)?;
            Ok((
                r.get::<_, String>(0)?,
                Row {
                    level: Level::from_enabled(r.get::<_, i64>(1)? != 0),
                    source: if source == Source::Mobile.as_str() {
                        Source::Mobile
                    } else {
                        Source::Desktop
                    },
                    expires_at: r.get(3)?,
                    device_id: r.get(4)?,
                    device_name: r.get(5)?,
                    updated_at: r.get(6)?,
                },
            ))
        })?
        .collect::<rusqlite::Result<HashMap<_, _>>>()?;
    Ok(Loaded { revision, rows })
}

fn read_meta(conn: &Connection, key: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row("SELECT value FROM app_meta WHERE key = ?1", [key], |r| {
        r.get(0)
    })
    .optional()
}

pub fn read_revision(conn: &Connection) -> rusqlite::Result<u64> {
    Ok(read_meta(conn, REVISION_KEY)?
        .and_then(|v| v.trim().parse().ok())
        .unwrap_or(0))
}

/// 事务内 revision +1，返回新值（不存在时写 1）。
fn bump(tx: &Transaction<'_>) -> rusqlite::Result<u64> {
    let next = read_revision(tx)? + 1;
    tx.execute(
        "INSERT INTO app_meta (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![REVISION_KEY, next.to_string()],
    )?;
    Ok(next)
}

fn put_row(tx: &Transaction<'_>, thread_id: &str, row: Option<&Row>) -> rusqlite::Result<()> {
    match row {
        None => {
            tx.execute(
                "DELETE FROM thread_safety_state WHERE thread_id = ?1",
                [thread_id],
            )?;
        }
        Some(row) => {
            tx.execute(
                "INSERT INTO thread_safety_state
                    (thread_id, enabled, source, expires_at, device_id, device_name, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(thread_id) DO UPDATE SET enabled = excluded.enabled,
                    source = excluded.source, expires_at = excluded.expires_at,
                    device_id = excluded.device_id, device_name = excluded.device_name,
                    updated_at = excluded.updated_at",
                params![
                    thread_id,
                    i64::from(row.level.enabled()),
                    row.source.as_str(),
                    row.expires_at,
                    row.device_id,
                    row.device_name,
                    row.updated_at
                ],
            )?;
        }
    }
    Ok(())
}

/// 同一个事务里：revision +1，再写（或删）一行。返回新 revision。
pub fn apply(root: &Path, thread_id: &str, row: Option<&Row>) -> rusqlite::Result<u64> {
    let mut conn = open(root)?;
    let tx = conn.transaction()?;
    let revision = bump(&tx)?;
    put_row(&tx, thread_id, row)?;
    tx.commit()?;
    Ok(revision)
}

/// 全局变化：事务里只递增计数器。
pub fn bump_only(root: &Path) -> rusqlite::Result<u64> {
    let mut conn = open(root)?;
    let tx = conn.transaction()?;
    let revision = bump(&tx)?;
    tx.commit()?;
    Ok(revision)
}

/// 一次性导入的结果：`(新 revision, 导入的行)`。
pub type Imported = (u64, Vec<(String, Row)>);

/// §9.4 一次性导入：已置位返回 `None`；否则写入（已有行的跳过），置位并 +1。
/// 返回 `(新 revision, 导入的行)`。
pub fn import(root: &Path, entries: &[(String, Row)]) -> rusqlite::Result<Option<Imported>> {
    let mut conn = open(root)?;
    let tx = conn.transaction()?;
    if read_meta(&tx, APP_META_KEY_THREAD_SAFETY_IMPORTED)?.as_deref() == Some("1") {
        return Ok(None);
    }
    let mut written = Vec::new();
    for (thread_id, row) in entries {
        let exists: bool = tx
            .query_row(
                "SELECT 1 FROM thread_safety_state WHERE thread_id = ?1",
                [thread_id],
                |_| Ok(true),
            )
            .optional()?
            .unwrap_or(false);
        let thread_exists: bool = tx
            .query_row("SELECT 1 FROM thread WHERE id = ?1", [thread_id], |_| {
                Ok(true)
            })
            .optional()?
            .unwrap_or(false);
        if exists || !thread_exists {
            continue;
        }
        put_row(&tx, thread_id, Some(row))?;
        written.push((thread_id.clone(), row.clone()));
    }
    let revision = bump(&tx)?;
    tx.execute(
        "INSERT INTO app_meta (key, value) VALUES (?1, '1')
         ON CONFLICT(key) DO UPDATE SET value = '1'",
        [APP_META_KEY_THREAD_SAFETY_IMPORTED],
    )?;
    tx.commit()?;
    Ok(Some((revision, written)))
}

/// 删一条对话的状态行与插件登记，返回删前是否有状态行。
/// 表不存在（从没用过本功能）视为已删。
pub fn delete_for_thread(conn: &Connection, thread_id: &str) -> rusqlite::Result<bool> {
    let mut had_row = false;
    for (sql, is_state) in [
        ("DELETE FROM thread_safety_state WHERE thread_id = ?1", true),
        (
            "DELETE FROM thread_plugin_registry WHERE thread_id = ?1",
            false,
        ),
    ] {
        match conn.execute(sql, [thread_id]) {
            Ok(n) => had_row |= is_state && n > 0,
            Err(rusqlite::Error::SqliteFailure(_, Some(msg))) if msg.contains(NO_SUCH_TABLE) => {}
            Err(error) => return Err(error),
        }
    }
    Ok(had_row)
}

// ── 桌面对话插件登记（§9.1′） ─────────────────────────────

/// 整组覆盖；空集合删除该行。不加 revision、不广播。
pub fn registry_set(
    root: &Path,
    thread_id: &str,
    plugin_ids: &[String],
    now: i64,
) -> rusqlite::Result<()> {
    let conn = open(root)?;
    if plugin_ids.is_empty() {
        conn.execute(
            "DELETE FROM thread_plugin_registry WHERE thread_id = ?1",
            [thread_id],
        )?;
        return Ok(());
    }
    let json = serde_json::to_string(plugin_ids).unwrap_or_else(|_| "[]".into());
    conn.execute(
        "INSERT INTO thread_plugin_registry (thread_id, plugin_ids, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(thread_id) DO UPDATE SET plugin_ids = excluded.plugin_ids,
            updated_at = excluded.updated_at",
        params![thread_id, json, now],
    )?;
    Ok(())
}

/// 卸载并「同时删除数据」时把插件从各桌面对话的登记里去掉，去空的行删掉（同 [`registry_set`]）；
/// 解析不了的行不动，不加 revision、不广播，表不存在视为没有登记。由调用方事务包住，返回改动行数。
pub(crate) fn registry_forget_plugin(
    conn: &Connection,
    plugin_id: &str,
    now: i64,
) -> rusqlite::Result<usize> {
    let mut statement =
        match conn.prepare("SELECT thread_id, plugin_ids FROM thread_plugin_registry") {
            Ok(statement) => statement,
            Err(rusqlite::Error::SqliteFailure(_, Some(msg))) if msg.contains(NO_SUCH_TABLE) => {
                return Ok(0);
            }
            Err(error) => return Err(error),
        };
    let rows: Vec<(String, String)> = statement
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut changed = 0;
    for (thread_id, raw) in rows {
        let Ok(ids) = serde_json::from_str::<Vec<String>>(&raw) else {
            continue;
        };
        let kept: Vec<&String> = ids.iter().filter(|id| id.as_str() != plugin_id).collect();
        if kept.len() == ids.len() {
            continue;
        }
        if kept.is_empty() {
            conn.execute(
                "DELETE FROM thread_plugin_registry WHERE thread_id = ?1",
                [&thread_id],
            )?;
        } else {
            let json = serde_json::to_string(&kept).unwrap_or_else(|_| "[]".into());
            conn.execute(
                "UPDATE thread_plugin_registry SET plugin_ids = ?2, updated_at = ?3 WHERE thread_id = ?1",
                params![thread_id, json, now],
            )?;
        }
        changed += 1;
    }
    Ok(changed)
}

pub fn registry_get(root: &Path, thread_id: &str) -> rusqlite::Result<Vec<String>> {
    let conn = open(root)?;
    let raw: Option<String> = conn
        .query_row(
            "SELECT plugin_ids FROM thread_plugin_registry WHERE thread_id = ?1",
            [thread_id],
            |r| r.get(0),
        )
        .optional()?;
    Ok(raw
        .and_then(|json| serde_json::from_str(&json).ok())
        .unwrap_or_default())
}
