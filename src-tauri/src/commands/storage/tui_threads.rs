//! TUI 桥（`crate::tui_bridge`）用的只读入口：列全部对话、读一条对话的尾部若干段、读方案段。
//!
//! 终端客户端和桌面端看的是同一份对话，所以这里不另存，只把 `thread_db` 里现成的
//! 读口包一层：和 [`super::channel_threads::ChannelThreads`] 一样持 `index_lock`，
//! 免得读到 Tauri command 侧写了一半的事务。
//!
//! **不整读正文**（11-28 P0）：终端每次收到当前对话的 `messages` 变更（300 毫秒合并一次）都会重拉，
//! 长对话有几万段；整读整解析再取尾部会让宿主每分钟分配几 GB、长时间占着 `index_lock`。
//! 逐段行只按序号取需要的行；仍是旧格式整段数组的对话才退回整读（旧格式只在未迁移的库里有）。

use rusqlite::{params, Connection};
use serde_json::Value;

use crate::commands::error::SerializableError;
use crate::state::AppState;
use crate::storage::db::thread_content;

use super::thread_db;
use super::tui_threads_page as page;
use super::types::{thread_err, ThreadInfo};

const SEG_TYPE_PLAN: &str = "plan";
const COUNT_ROWS: &str = "SELECT COUNT(*) FROM segment_row WHERE thread_id = ?1";
/// 与 `thread_content` 的读序（`seq_no, created_at_ms, ord`）相反，取完再倒回来。顺带取出位置列，
/// 给往前翻页的游标用（[`page`]）。
const TAIL_ROWS: &str =
    "SELECT content_json, COALESCE(seq_no, -1), COALESCE(created_at_ms, -1), ord \
     FROM segment_row WHERE thread_id = ?1 \
     ORDER BY seq_no DESC, created_at_ms DESC, ord DESC LIMIT ?2";
/// 只取方案段：过滤在 SQLite 里做，宿主只解析命中的几段。
const PLAN_ROWS: &str = "SELECT content_json FROM segment_row WHERE thread_id = ?1 \
     AND json_extract(content_json, '$.segType') = ?2 ORDER BY seq_no, created_at_ms, ord";

/// 一条对话的尾部（或往前翻的一页）：若干段（读序，旧的在前）、它前面还省掉的段数，
/// 以及再往前翻用的游标（没有更早的段时为 `None`）。
#[derive(Debug, Default, PartialEq)]
pub(crate) struct Tail {
    pub segments: Vec<Value>,
    pub omitted: usize,
    pub next_before: Option<String>,
}

fn parse_rows(rows: Vec<String>) -> Vec<Value> {
    rows.iter()
        .filter_map(|row| serde_json::from_str(row).ok())
        .collect()
}

/// 旧格式（整段数组）对话的全部段；没有正文时为空表。
pub(super) fn legacy_segments(conn: &Connection, thread_id: &str) -> rusqlite::Result<Vec<Value>> {
    Ok(thread_content::read(conn, thread_id)?
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default())
}

pub(super) fn tail_on(conn: &Connection, thread_id: &str, limit: usize) -> rusqlite::Result<Tail> {
    let total: i64 = conn.query_row(COUNT_ROWS, [thread_id], |row| row.get(0))?;
    if total == 0 {
        let segments = legacy_segments(conn, thread_id)?;
        let end = segments.len();
        return Ok(page::legacy_slice(segments, end, limit));
    }
    let wanted = i64::try_from(limit).unwrap_or(i64::MAX);
    let mut statement = conn.prepare_cached(TAIL_ROWS)?;
    let rows = statement
        .query_map(params![thread_id, wanted], page::keyed_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(page::rows_to_tail(
        rows,
        usize::try_from(total).unwrap_or(usize::MAX),
    ))
}

pub(super) fn plan_segments_on(conn: &Connection, thread_id: &str) -> rusqlite::Result<Vec<Value>> {
    let total: i64 = conn.query_row(COUNT_ROWS, [thread_id], |row| row.get(0))?;
    if total == 0 {
        let mut segments = legacy_segments(conn, thread_id)?;
        segments.retain(|segment| {
            segment.get("segType").and_then(Value::as_str) == Some(SEG_TYPE_PLAN)
        });
        return Ok(segments);
    }
    let mut statement = conn.prepare_cached(PLAN_ROWS)?;
    let rows = statement
        .query_map(params![thread_id, SEG_TYPE_PLAN], |row| {
            row.get::<_, String>(0)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(parse_rows(rows))
}

/// 终端跟随桌面推送时会频繁读尾页；复用同账号的连接，不在异步执行器上开库或读大页。
pub(super) async fn read<T: Send + 'static>(
    state: &AppState,
    op: &'static str,
    f: impl FnOnce(&Connection) -> rusqlite::Result<T> + Send + 'static,
) -> Result<T, SerializableError> {
    let _guard = state.conversations_index_lock.lock().await;
    let root = state.user_root();
    tokio::task::spawn_blocking(move || {
        let lease = crate::storage::db::user_db_pool::checkout(&root)
            .map_err(|e| thread_err("tui_threads.open_user_db", e))?;
        lease.run(|conn| f(conn)).map_err(|e| thread_err(op, e))
    })
    .await
    .map_err(|e| thread_err(op, e))?
}

/// 全部对话，最近更新的在最前。
pub(crate) async fn list_recent(state: &AppState) -> Result<Vec<ThreadInfo>, SerializableError> {
    let mut rows = read(state, "tui_threads.list", thread_db::list_threads).await?;
    rows.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(rows)
}

/// 一条对话记下的模式签名（宿主每次发送写的 `thread.mode_signature`）；对话不存在或没记过为 `None`。
pub(crate) async fn mode_signature(
    state: &AppState,
    thread_id: &str,
) -> Result<Option<String>, SerializableError> {
    use rusqlite::OptionalExtension;
    let id = thread_id.to_owned();
    read(state, "tui_threads.get", move |db| {
        db.query_row(
            "SELECT mode_signature FROM thread WHERE id = ?1",
            [id],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()
        .map(Option::flatten)
    })
    .await
}

/// 一条对话最后 `limit` 段（前端 `ChatSegment` 形状，原样）与省掉的段数。对话不存在或没有消息时为空。
pub(crate) async fn load_tail(
    state: &AppState,
    thread_id: &str,
    limit: usize,
) -> Result<Tail, SerializableError> {
    let id = thread_id.to_owned();
    read(state, "tui_threads.tail", move |db| tail_on(db, &id, limit)).await
}

/// 一条对话里的全部方案段（读序）。对话不存在或没有方案段时为空表。
pub(crate) async fn load_plan_segments(
    state: &AppState,
    thread_id: &str,
) -> Result<Vec<Value>, SerializableError> {
    let id = thread_id.to_owned();
    read(state, "tui_threads.plans", move |db| {
        plan_segments_on(db, &id)
    })
    .await
}

#[cfg(test)]
#[path = "tui_threads_tests.rs"]
mod tests;
