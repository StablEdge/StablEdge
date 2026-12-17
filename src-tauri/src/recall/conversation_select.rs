//! `conversation(action="get")` 带 `segment_ids` 时，逐段行格式的线程按 id 逐条查（046 故障）。
//!
//! 旧做法把整条线程正文读进内存再筛，4 万段的线程读 1 段也会超时。现在每个 id 走
//! `idx_segment_row_seg (thread_id, seg_id)` 取行；没有 `id` 的段沿用 `<role>-<ord>` 兜底 id，按 `ord` 取。
//! 取到的行仍过 [`visible_segment`]（不可见段、角色对不上的兜底 id 都不返回），按线程顺序排好后
//! 经 `final_reply_recall::mark_page` 标出进度段。超过单行上限（`row_scan::ROW_PARSE_MAX_BYTES`）
//! 的行与分页读取同口径按不可见处理。输出与旧路径一致：不带 `index`。
//!
//! 仍是 v48 旧格式（整段数组一行）的线程、或不带 `segment_ids` 的调用，仍整读后筛选（[`whole_thread`]）。

use std::collections::BTreeSet;

use rusqlite::{params, Connection};
use serde_json::Value;

use super::conversation_page::has_rows;
use super::{index_error, visible_segment, VisibleConversationSegment, CONVERSATION_NOT_VISIBLE};
use crate::recall::row_scan::ROW_PARSE_MAX_BYTES;

const SELECT_COLUMNS: &str = "SELECT ord, seq_no, created_at_ms,
        CASE WHEN octet_length(content_json) <= ?3 THEN content_json END
 FROM segment_row";
const FALLBACK_ROLES: [&str; 2] = ["user", "assistant_final"];

/// `(seq_no, created_at_ms, ord)` 排序键（`None` 最小，与 `ORDER BY` 升序一致）与该行正文。
type KeyedRow = ((Option<i64>, Option<i64>, i64), Option<String>);

/// 兜底 id `<role>-<n>` 里的 `n`。
fn fallback_ord(id: &str) -> Option<i64> {
    let (role, ord) = id.rsplit_once('-')?;
    FALLBACK_ROLES.contains(&role).then(|| ord.parse().ok())?
}

fn query_rows(
    conn: &Connection,
    sql: &str,
    thread_id: &str,
    key: &dyn rusqlite::ToSql,
) -> rusqlite::Result<Vec<KeyedRow>> {
    let mut statement = conn.prepare_cached(sql)?;
    let rows = statement.query_map(params![thread_id, key, ROW_PARSE_MAX_BYTES], |row| {
        Ok(((row.get(1)?, row.get(2)?, row.get(0)?), row.get(3)?))
    })?;
    rows.collect()
}

/// [`super::get`] 的取段（未做字数截断）。
pub(super) fn select(
    conn: &Connection,
    thread_id: &str,
    segment_ids: Option<&[String]>,
) -> Result<Vec<VisibleConversationSegment>, String> {
    match segment_ids {
        Some(ids) if has_rows(conn, thread_id)? => select_rows(conn, thread_id, ids),
        _ => whole_thread(conn, thread_id, segment_ids),
    }
}

/// 整读整条线程后整体推导进度段，再按 `segment_ids` 筛选（从 `get` 原样搬来）。
fn whole_thread(
    conn: &Connection,
    thread_id: &str,
    segment_ids: Option<&[String]>,
) -> Result<Vec<VisibleConversationSegment>, String> {
    let content_json = crate::storage::db::thread_content::read(conn, thread_id)
        .map_err(index_error)?
        .ok_or_else(|| format!("{CONVERSATION_NOT_VISIBLE}: thread is not visible"))?;
    let mut segments =
        crate::recall::final_reply_recall::with_progress(&content_json, visible_segment);
    if let Some(ids) = segment_ids {
        segments.retain(|segment| ids.contains(&segment.segment_id));
    }
    Ok(segments)
}

fn select_rows(
    conn: &Connection,
    thread_id: &str,
    ids: &[String],
) -> Result<Vec<VisibleConversationSegment>, String> {
    let by_id = format!("{SELECT_COLUMNS} WHERE thread_id = ?1 AND seg_id = ?2");
    let by_ord = format!("{SELECT_COLUMNS} WHERE thread_id = ?1 AND ord = ?2 AND seg_id = ''");
    let wanted: BTreeSet<&str> = ids.iter().map(String::as_str).collect();
    let mut rows: Vec<KeyedRow> = Vec::new();
    for id in &wanted {
        rows.extend(query_rows(conn, &by_id, thread_id, id).map_err(index_error)?);
        if let Some(ord) = fallback_ord(id) {
            rows.extend(query_rows(conn, &by_ord, thread_id, &ord).map_err(index_error)?);
        }
    }
    rows.sort_by_key(|(key, _)| *key);
    rows.dedup_by_key(|(key, _)| key.2);
    let segments: Vec<VisibleConversationSegment> = rows
        .into_iter()
        .filter_map(|((_, _, ord), content)| {
            let value = serde_json::from_str::<Value>(content.as_deref()?).ok()?;
            let mut segment = visible_segment(usize::try_from(ord).ok()?, &value)?;
            segment.index = Some(ord);
            wanted
                .contains(segment.segment_id.as_str())
                .then_some(segment)
        })
        .collect();
    let mut segments = crate::recall::final_reply_recall::mark_page(conn, thread_id, segments)?;
    for segment in &mut segments {
        segment.index = None;
    }
    Ok(segments)
}
