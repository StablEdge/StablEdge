//! TUI 长对话往前翻页（plan-c-t1b §5）：`threads.messages` 带 `before` 游标时取更早的一页。
//!
//! 游标对客户端不透明，格式只在宿主里定义（以后可以改）：
//! - 逐段行存储：`r1.<seq>.<ms>.<ord>`，`seq = COALESCE(seq_no, -1)`、`ms = COALESCE(created_at_ms, -1)`，
//!   `ord` 是行的 `ord`；主键是 `(thread_id, ord)`，三元组唯一。
//! - 旧格式（整段数组）：`l1.<index>`，本页最老一段在数组里的下标。
//!
//! 和尾页一样**不整读正文**：比较只用索引 `idx_segment_row_order` 里的列，命中的行才读 `content_json`；
//! 只读，照旧持 `conversations_index_lock`。`thread_paging.rs`（图形版分页）不动。

use rusqlite::{params, Connection, Row};
use serde_json::Value;

use crate::commands::error::SerializableError;
use crate::state::AppState;

use super::tui_threads::{legacy_segments, Tail};
use super::types::thread_err;

/// 带 `before` 时 `limit` 的默认值与上限（超出按上限截断）。
pub(crate) const BEFORE_DEFAULT_LIMIT: usize = 200;
pub(crate) const BEFORE_MAX_LIMIT: usize = 500;

const ROW_PREFIX: &str = "r1";
const LEGACY_PREFIX: &str = "l1";
const SEPARATOR: char = '.';

const COUNT_ROWS: &str = "SELECT COUNT(*) FROM segment_row WHERE thread_id = ?1";
/// 比游标更早的行：与尾页同一个倒序（`tui_threads::TAIL_ROWS`），取完再倒回来。
const PAGE_ROWS: &str =
    "SELECT content_json, COALESCE(seq_no, -1), COALESCE(created_at_ms, -1), ord \
     FROM segment_row WHERE thread_id = ?1 \
     AND (COALESCE(seq_no, -1), COALESCE(created_at_ms, -1), ord) < (?2, ?3, ?4) \
     ORDER BY seq_no DESC, created_at_ms DESC, ord DESC LIMIT ?5";
const COUNT_OLDER: &str = "SELECT COUNT(*) FROM segment_row WHERE thread_id = ?1 \
     AND (COALESCE(seq_no, -1), COALESCE(created_at_ms, -1), ord) < (?2, ?3, ?4)";

/// 一行在读序里的位置。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct RowKey {
    pub seq: i64,
    pub ms: i64,
    pub ord: i64,
}

/// 解析好的游标。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Cursor {
    Row(RowKey),
    Legacy(usize),
}

impl Cursor {
    pub(crate) fn encode(self) -> String {
        match self {
            Self::Row(key) => format!(
                "{ROW_PREFIX}{SEPARATOR}{}{SEPARATOR}{}{SEPARATOR}{}",
                key.seq, key.ms, key.ord
            ),
            Self::Legacy(index) => format!("{LEGACY_PREFIX}{SEPARATOR}{index}"),
        }
    }

    /// 解析不了为 `None`（桥回 `TUI_BRIDGE_BAD_REQUEST`）。
    pub(crate) fn parse(raw: &str) -> Option<Self> {
        let parts: Vec<&str> = raw.trim().split(SEPARATOR).collect();
        match parts.as_slice() {
            [ROW_PREFIX, seq, ms, ord] => Some(Self::Row(RowKey {
                seq: seq.parse().ok()?,
                ms: ms.parse().ok()?,
                ord: ord.parse().ok()?,
            })),
            [LEGACY_PREFIX, index] => Some(Self::Legacy(index.parse().ok()?)),
            _ => None,
        }
    }
}

/// 带 `before` 时的条数：没给用默认，超过上限截到上限。
pub(crate) fn before_limit(requested: Option<usize>) -> usize {
    requested
        .filter(|n| *n > 0)
        .unwrap_or(BEFORE_DEFAULT_LIMIT)
        .min(BEFORE_MAX_LIMIT)
}

/// 查询行 → （正文，位置）。
pub(super) fn keyed_row(row: &Row<'_>) -> rusqlite::Result<(String, RowKey)> {
    Ok((
        row.get(0)?,
        RowKey {
            seq: row.get(1)?,
            ms: row.get(2)?,
            ord: row.get(3)?,
        },
    ))
}

/// 倒序取到的行（新的在前）→ 一页：倒回读序，`older` 是包括本页在内比上一页更早的总行数。
pub(super) fn rows_to_tail(mut rows: Vec<(String, RowKey)>, older: usize) -> Tail {
    rows.reverse();
    let omitted = older.saturating_sub(rows.len());
    let next_before = rows
        .first()
        .filter(|_| omitted > 0)
        .map(|(_, key)| Cursor::Row(*key).encode());
    let segments = rows
        .iter()
        .filter_map(|(raw, _)| serde_json::from_str::<Value>(raw).ok())
        .collect();
    Tail {
        segments,
        omitted,
        next_before,
    }
}

/// 旧格式整段数组里 `end` 之前的最后 `limit` 段。
pub(super) fn legacy_slice(mut segments: Vec<Value>, end: usize, limit: usize) -> Tail {
    let end = end.min(segments.len());
    let start = end.saturating_sub(limit);
    segments.truncate(end);
    segments.drain(..start);
    Tail {
        segments,
        omitted: start,
        next_before: (start > 0).then(|| Cursor::Legacy(start).encode()),
    }
}

/// 游标之前的一页；游标格式和这条对话的存储格式对不上（或旧格式下标越界）为 `None`。
pub(super) fn page_on(
    conn: &Connection,
    thread_id: &str,
    cursor: Cursor,
    limit: usize,
) -> rusqlite::Result<Option<Tail>> {
    let total: i64 = conn.query_row(COUNT_ROWS, [thread_id], |row| row.get(0))?;
    match cursor {
        Cursor::Legacy(index) if total == 0 => {
            let segments = legacy_segments(conn, thread_id)?;
            if index > segments.len() {
                return Ok(None);
            }
            Ok(Some(legacy_slice(segments, index, limit)))
        }
        Cursor::Row(key) if total > 0 => {
            let wanted = i64::try_from(limit).unwrap_or(i64::MAX);
            let older: i64 = conn.query_row(
                COUNT_OLDER,
                params![thread_id, key.seq, key.ms, key.ord],
                |row| row.get(0),
            )?;
            let mut statement = conn.prepare_cached(PAGE_ROWS)?;
            let rows = statement
                .query_map(
                    params![thread_id, key.seq, key.ms, key.ord, wanted],
                    keyed_row,
                )?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(Some(rows_to_tail(
                rows,
                usize::try_from(older).unwrap_or(usize::MAX),
            )))
        }
        _ => Ok(None),
    }
}

/// `threads.messages` 带 `before`：游标之前的 `limit` 段（读序）与再往前还剩的段数。
pub(crate) async fn load_page(
    state: &AppState,
    thread_id: &str,
    cursor: Cursor,
    limit: usize,
) -> Result<Option<Tail>, SerializableError> {
    let _guard = state.conversations_index_lock.lock().await;
    let conn = crate::storage::db::open_user_db(&state.user_root())
        .map_err(|e| thread_err("tui_threads.open_user_db", e))?;
    page_on(&conn, thread_id, cursor, limit).map_err(|e| thread_err("tui_threads.page", e))
}

#[cfg(test)]
#[path = "tui_threads_page_tests.rs"]
mod tests;
