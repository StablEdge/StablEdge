//! 对话索引按 rowid 删除。映射表定义与 SQL 见 `storage::db::conversation_fts_key`。
//!
//! 每个库文件在进程内有一个状态：
//! - 首次使用：登记为「校验中」并起后台校验（`fts_key_reconcile.rs`）。校验完成前删除一律
//!   走整表扫（[`Mode::Scan`]），但写入照常维护映射。
//! - 校验通过：库里写入新令牌、进程内记为 Ready。之后库里的令牌与进程内一致才按映射删除
//!   （[`Mode::Mapped`]）；不一致说明库文件被换过，回到整表扫并重新校验。
//! - 按 rowid 删除有任何一行影响 0 行（映射指错）、映射维护出错：本次改走整表扫，并重新校验。
//! - 后台校验反复失败：本进程不再用映射（[`Mode::ScanOnly`]），下次启动再试。
//!
//! 误删防护：按 rowid 删除时同时核对 `thread_id` 与 `segment_id`，映射指向别的行时影响 0 行，
//! 不会删掉别的线程或别的段。映射缺行（旧版本写了 FTS 没写映射）在进程内查不出来，所以每次
//! 启动都先完整校验一遍，校验完成前不信任映射。
//!
//! 所有函数都必须在写事务里调用（由 `conversation_index` 保证），FTS 与映射同进同退。

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use rusqlite::{params, Connection, ToSql};

use super::conversation::VisibleConversationSegment;
use crate::storage::db::conversation_fts_key::{
    RUNTIME_KEY_CONVERSATION_FTS_KEY_TOKEN, SQL_FTS_DELETE_BY_ROWID, SQL_FTS_INSERT,
    SQL_FTS_SCAN_DELETE_SEGMENTS, SQL_FTS_SCAN_DELETE_THREAD, SQL_KEY_DELETE_SEGMENTS,
    SQL_KEY_DELETE_THREAD, SQL_KEY_SELECT_SEGMENTS, SQL_KEY_SELECT_THREAD, SQL_KEY_UPSERT,
};
use crate::storage::db::runtime_get;

#[path = "fts_key_reconcile.rs"]
mod reconcile;

const SQL_MAIN_DB_FILE: &str = "SELECT file FROM pragma_database_list WHERE name = 'main'";

/// 本次写入怎么删旧行。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Mode {
    /// 映射已校验且库未被替换：按映射里的 rowid 删除。
    Mapped,
    /// 映射还不可信：整表扫删除，但照常维护映射。
    Scan,
    /// 内存库或本进程校验失败：整表扫删除，不碰映射。
    ScanOnly,
}

impl Mode {
    fn maintains_key(self) -> bool {
        self != Mode::ScanOnly
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Phase {
    /// 后台校验进行中；`again` 表示期间又发现了问题，跑完要再来一轮。
    Reconciling {
        again: bool,
    },
    Ready {
        token: String,
    },
    Failed,
}

fn phases() -> &'static Mutex<HashMap<String, Phase>> {
    static PHASES: OnceLock<Mutex<HashMap<String, Phase>>> = OnceLock::new();
    PHASES.get_or_init(Default::default)
}

/// 主库文件路径；内存库、临时库没有路径，返回 `None`。
fn db_path(conn: &Connection) -> Option<String> {
    conn.query_row(SQL_MAIN_DB_FILE, [], |row| row.get::<_, String>(0))
        .ok()
        .filter(|path| !path.is_empty())
}

fn stored_token(conn: &Connection) -> Option<String> {
    runtime_get(conn, RUNTIME_KEY_CONVERSATION_FTS_KEY_TOKEN)
        .ok()
        .flatten()
}

pub(crate) fn mode(conn: &Connection) -> Mode {
    let Some(path) = db_path(conn) else {
        return Mode::ScanOnly;
    };
    let current = match phases().lock() {
        Ok(mut phases) => {
            let current = phases.get(&path).cloned();
            if current.is_none() {
                phases.insert(path.clone(), Phase::Reconciling { again: false });
            }
            current
        }
        Err(_) => return Mode::ScanOnly,
    };
    match current {
        None => {
            reconcile::spawn(path);
            Mode::Scan
        }
        Some(Phase::Reconciling { .. }) => Mode::Scan,
        Some(Phase::Failed) => Mode::ScanOnly,
        Some(Phase::Ready { token }) if stored_token(conn).as_deref() == Some(token.as_str()) => {
            Mode::Mapped
        }
        Some(Phase::Ready { .. }) => {
            request_reconcile_path(&path);
            Mode::Scan
        }
    }
}

fn request_reconcile(conn: &Connection) {
    if let Some(path) = db_path(conn) {
        request_reconcile_path(&path);
    }
}

fn request_reconcile_path(path: &str) {
    let start = match phases().lock() {
        Ok(mut phases) => match phases.get(path).cloned() {
            Some(Phase::Failed) => false,
            Some(Phase::Reconciling { .. }) => {
                phases.insert(path.to_owned(), Phase::Reconciling { again: true });
                false
            }
            Some(Phase::Ready { .. }) | None => {
                phases.insert(path.to_owned(), Phase::Reconciling { again: false });
                true
            }
        },
        Err(_) => false,
    };
    if start {
        reconcile::spawn(path.to_owned());
    }
}

/// 一轮校验成功。期间又有人请求过校验就返回 `true`，调用方再跑一轮。
fn finish(path: &str, token: String) -> bool {
    let Ok(mut phases) = phases().lock() else {
        return false;
    };
    let again = matches!(phases.get(path), Some(Phase::Reconciling { again: true }));
    let next = if again {
        Phase::Reconciling { again: false }
    } else {
        Phase::Ready { token }
    };
    phases.insert(path.to_owned(), next);
    again
}

fn fail(path: &str) {
    if let Ok(mut phases) = phases().lock() {
        phases.insert(path.to_owned(), Phase::Failed);
    }
}

/// 映射维护出错时不拖垮保存：事务还在就记 warn、请求重新校验并继续；错误已经把事务带崩
/// （连接回到自动提交）就交给调用方整体回滚。
fn tolerate<T>(conn: &Connection, result: rusqlite::Result<T>) -> rusqlite::Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) if conn.is_autocommit() => Err(error),
        Err(error) => {
            tracing::warn!(error = %error, "conversation fts key maintenance failed; reconciling");
            request_reconcile(conn);
            Ok(None)
        }
    }
}

struct DeleteSql {
    select_key: &'static str,
    delete_key: &'static str,
    scan_delete: &'static str,
}

const THREAD_SQL: DeleteSql = DeleteSql {
    select_key: SQL_KEY_SELECT_THREAD,
    delete_key: SQL_KEY_DELETE_THREAD,
    scan_delete: SQL_FTS_SCAN_DELETE_THREAD,
};

const SEGMENTS_SQL: DeleteSql = DeleteSql {
    select_key: SQL_KEY_SELECT_SEGMENTS,
    delete_key: SQL_KEY_DELETE_SEGMENTS,
    scan_delete: SQL_FTS_SCAN_DELETE_SEGMENTS,
};

/// 删除整个线程的索引行。
pub(crate) fn delete_thread(
    conn: &Connection,
    mode: Mode,
    thread_id: &str,
) -> rusqlite::Result<()> {
    delete_rows(conn, mode, thread_id, &THREAD_SQL, params![thread_id])
}

/// 删除线程里这些段的索引行；`ids_json` 是段 id 的 JSON 数组。
pub(crate) fn delete_segments(
    conn: &Connection,
    mode: Mode,
    thread_id: &str,
    ids_json: &str,
) -> rusqlite::Result<()> {
    delete_rows(
        conn,
        mode,
        thread_id,
        &SEGMENTS_SQL,
        params![thread_id, ids_json],
    )
}

fn delete_rows(
    conn: &Connection,
    mode: Mode,
    thread_id: &str,
    sql: &DeleteSql,
    args: &[&dyn ToSql],
) -> rusqlite::Result<()> {
    if mode == Mode::Mapped {
        if let Some(rows) = tolerate(conn, key_rows(conn, sql.select_key, args))? {
            if delete_by_rowid(conn, thread_id, &rows)? {
                tolerate(conn, conn.execute(sql.delete_key, args))?;
                return Ok(());
            }
            tracing::warn!("conversation fts key points at a missing row; reconciling");
            request_reconcile(conn);
        }
    }
    conn.execute(sql.scan_delete, args)?;
    if mode.maintains_key() {
        tolerate(conn, conn.execute(sql.delete_key, args))?;
    }
    Ok(())
}

fn key_rows(
    conn: &Connection,
    sql: &str,
    args: &[&dyn ToSql],
) -> rusqlite::Result<Vec<(i64, String)>> {
    let mut statement = conn.prepare_cached(sql)?;
    let mut rows = Vec::new();
    for row in statement.query_map(args, |row| Ok((row.get(0)?, row.get(1)?)))? {
        rows.push(row?);
    }
    Ok(rows)
}

/// 逐行按 rowid 删除；每行都恰好删掉一行才返回 `true`。
fn delete_by_rowid(
    conn: &Connection,
    thread_id: &str,
    rows: &[(i64, String)],
) -> rusqlite::Result<bool> {
    let mut statement = conn.prepare_cached(SQL_FTS_DELETE_BY_ROWID)?;
    let mut all_matched = true;
    for (rowid, segment_id) in rows {
        if statement.execute(params![rowid, thread_id, segment_id])? != 1 {
            all_matched = false;
        }
    }
    Ok(all_matched)
}

/// 插入一行索引，并在同一事务里记下它的 rowid。
pub(crate) fn insert(
    conn: &Connection,
    mode: Mode,
    thread_id: &str,
    workspace_uuid: Option<&str>,
    segment: &VisibleConversationSegment,
) -> rusqlite::Result<()> {
    conn.prepare_cached(SQL_FTS_INSERT)?.execute(params![
        thread_id,
        segment.segment_id,
        workspace_uuid.unwrap_or_default(),
        segment.role,
        segment.content,
    ])?;
    if mode.maintains_key() {
        let rowid = conn.last_insert_rowid();
        tolerate(
            conn,
            conn.execute(
                SQL_KEY_UPSERT,
                params![rowid, thread_id, segment.segment_id],
            ),
        )?;
    }
    Ok(())
}

/// 测试用：在调用方连接上同步跑一轮校验（批大小可调），完成后状态变为 Ready。
#[cfg(test)]
pub(crate) fn reconcile_now(
    conn: &Connection,
    batch: i64,
) -> rusqlite::Result<reconcile::ReconcileStats> {
    reconcile::reconcile_with_batch(conn, batch)
}

/// 测试用：忘掉这个库的进程内状态，模拟进程重启。
#[cfg(test)]
pub(crate) fn forget(conn: &Connection) {
    if let (Some(path), Ok(mut map)) = (db_path(conn), phases().lock()) {
        map.remove(&path);
    }
}

#[cfg(test)]
#[path = "fts_key_tests.rs"]
mod tests;
