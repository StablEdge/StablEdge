//! `user.db` 存储：表 `thread_access_scope_state` 与 `app_meta.thread_access_scope_revision`。
//!
//! 建表用幂等的 `CREATE … IF NOT EXISTS`，只在第一次写入时建，不占 schema 版本号。读路径
//! （[`load`]、[`forget`]）不建库也不建表：从没用过本功能的账号保持原样。
//! 回滚：备份 user.db 后删除这张表与 `app_meta` 的这个键。
use std::collections::HashMap;
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension, Transaction};

use super::APP_META_KEY_THREAD_ACCESS_SCOPE_REVISION as REVISION_KEY;
use super::{Row, ScopeValue};
use crate::storage::db::{open_user_db, USER_DB_FILE};

/// SQLite 报「表不存在」时的消息片段：表按需建，从没用过本功能的库里没有它。
const NO_SUCH_TABLE: &str = "no such table";

const DDL: &str = "CREATE TABLE IF NOT EXISTS thread_access_scope_state (
    thread_id  TEXT PRIMARY KEY,
    scope      TEXT    NOT NULL,
    updated_at INTEGER NOT NULL
);";

fn missing_table(error: &rusqlite::Error) -> bool {
    matches!(error, rusqlite::Error::SqliteFailure(_, Some(msg)) if msg.contains(NO_SUCH_TABLE))
}

/// 账号库文件在不在。查不了（权限等）算读失败，不当成「没有」。
fn db_exists(root: &Path) -> Result<bool, String> {
    root.join(USER_DB_FILE)
        .try_exists()
        .map_err(|error| error.to_string())
}

#[derive(Debug, Default)]
pub struct Loaded {
    pub revision: u64,
    pub rows: HashMap<String, Row>,
}

/// 整表读出。库文件或表不存在都算「没有任何覆盖」；其余错误原样返回，调用方按受限处理。
pub fn load(root: &Path) -> Result<Loaded, String> {
    if !db_exists(root)? {
        return Ok(Loaded::default());
    }
    let conn = open_user_db(root).map_err(|error| error.to_string())?;
    let rows = match read_rows(&conn) {
        Ok(rows) => rows,
        Err(error) if missing_table(&error) => return Ok(Loaded::default()),
        Err(error) => return Err(error.to_string()),
    };
    let revision = read_revision(&conn).map_err(|error| error.to_string())?;
    Ok(Loaded { revision, rows })
}

fn read_rows(conn: &Connection) -> rusqlite::Result<HashMap<String, Row>> {
    let mut statement =
        conn.prepare("SELECT thread_id, scope, updated_at FROM thread_access_scope_state")?;
    let rows = statement
        .query_map([], |r| {
            let scope: String = r.get(1)?;
            Ok((
                r.get::<_, String>(0)?,
                Row {
                    scope: ScopeValue::from_stored(&scope),
                    updated_at: r.get(2)?,
                },
            ))
        })?
        .collect::<rusqlite::Result<HashMap<_, _>>>()?;
    Ok(rows)
}

fn read_revision(conn: &Connection) -> rusqlite::Result<u64> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM app_meta WHERE key = ?1",
            [REVISION_KEY],
            |r| r.get(0),
        )
        .optional()?;
    Ok(raw.and_then(|v| v.trim().parse().ok()).unwrap_or(0))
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

/// 同一个事务里：revision +1，再写（`None` 为删）一行。返回新 revision。
pub fn apply(root: &Path, thread_id: &str, row: Option<Row>) -> rusqlite::Result<u64> {
    let mut conn = open_user_db(root)?;
    conn.execute_batch(DDL)?;
    let tx = conn.transaction()?;
    let revision = bump(&tx)?;
    match row {
        None => {
            tx.execute(
                "DELETE FROM thread_access_scope_state WHERE thread_id = ?1",
                [thread_id],
            )?;
        }
        Some(row) => {
            tx.execute(
                "INSERT INTO thread_access_scope_state (thread_id, scope, updated_at)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(thread_id) DO UPDATE SET scope = excluded.scope,
                    updated_at = excluded.updated_at",
                params![thread_id, row.scope.as_str(), row.updated_at],
            )?;
        }
    }
    tx.commit()?;
    Ok(revision)
}

/// 删一条对话的覆盖行。删前有行才 revision +1 并返回新值；库或表不存在视为没有行。
pub fn forget(root: &Path, thread_id: &str) -> Result<Option<u64>, String> {
    if !db_exists(root)? {
        return Ok(None);
    }
    let mut conn = open_user_db(root).map_err(|error| error.to_string())?;
    let run = |conn: &mut Connection| -> rusqlite::Result<Option<u64>> {
        let tx = conn.transaction()?;
        let removed = match tx.execute(
            "DELETE FROM thread_access_scope_state WHERE thread_id = ?1",
            [thread_id],
        ) {
            Ok(removed) => removed,
            Err(error) if missing_table(&error) => return Ok(None),
            Err(error) => return Err(error),
        };
        if removed == 0 {
            return Ok(None);
        }
        let revision = bump(&tx)?;
        tx.commit()?;
        Ok(Some(revision))
    };
    run(&mut conn).map_err(|error| error.to_string())
}
