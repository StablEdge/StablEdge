//! 手机对话明细分批加载（配对方案 §6.26）的读库入口：每一轮的起点（目录）与按序号区间取段。
//!
//! - 一轮 = 一个用户段到下一个用户段之前（用户段口径同右侧问题导航，[`is_user_segment`]）；第一个用户段
//!   之前还有段时（分叉、导入）归入第 0 轮，来源记 [`SOURCE_SYSTEM`]。
//! - 起点取自 `thread_paging` 的用户消息索引（同 `thread_user_messages_list`，不读助手正文）；区间取段只读
//!   命中的行（`seq_no` 由前端 `getNextSeqNo` 单调分配，一轮的段落在 `[起点, 下一轮起点)`）。
//! - 旧格式（整段数组）的对话整读后再切，旧格式只在未迁移的库里有。
//! - 只读，连接从池里借（同 `thread_user_messages_list`）。
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

use crate::commands::error::SerializableError;
use crate::state::AppState;

use super::conversations_support::with_thread_db;
use super::thread_user_source::{is_user_segment, ThreadUserMessageOrigin};
use super::types::thread_err;
use super::{thread_db, thread_paging, tui_threads};

/// 第 0 轮的来源（与 `source` 的 user / peer / subagent 并列）。
pub(crate) const SOURCE_SYSTEM: &str = "system";

const COUNT_ROWS: &str = "SELECT COUNT(*) FROM segment_row WHERE thread_id = ?1";
const FIRST_ROW: &str = "SELECT content_json FROM segment_row WHERE thread_id = ?1 \
     ORDER BY seq_no, created_at_ms, ord LIMIT 1";
const RANGE_ROWS: &str = "SELECT content_json FROM segment_row WHERE thread_id = ?1 \
     AND COALESCE(seq_no, -1) >= ?2 AND (?3 IS NULL OR COALESCE(seq_no, -1) < ?3) \
     ORDER BY seq_no, created_at_ms, ord";

/// 一轮的起点（目录的一条）。
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct TurnStart {
    pub turn_id: String,
    pub seq: i64,
    pub at: i64,
    /// 用户段正文的前 300 字（第 0 轮为空）。
    pub content: String,
    /// 这一轮第一条回复用的模型（旧数据与「自动」为 `None`）。
    pub model_key: Option<String>,
    pub origin: ThreadUserMessageOrigin,
}

fn seq_of(segment: &Value) -> i64 {
    segment.get("seqNo").and_then(Value::as_i64).unwrap_or(-1)
}

fn created_of(segment: &Value) -> i64 {
    segment
        .get("createdAt")
        .and_then(Value::as_i64)
        .unwrap_or(0)
}

fn lead_turn(first: &Value) -> TurnStart {
    let turn_id = [first.get("turnId"), first.get("id")]
        .into_iter()
        .filter_map(|value| value.and_then(Value::as_str))
        .find(|id| !id.is_empty())
        .unwrap_or_default();
    TurnStart {
        turn_id: turn_id.to_owned(),
        seq: seq_of(first),
        at: created_of(first),
        content: String::new(),
        model_key: None,
        origin: ThreadUserMessageOrigin {
            source: SOURCE_SYSTEM.to_owned(),
            ..ThreadUserMessageOrigin::default()
        },
    }
}

fn row_count(conn: &Connection, thread_id: &str) -> rusqlite::Result<i64> {
    conn.query_row(COUNT_ROWS, [thread_id], |row| row.get(0))
}

fn sorted_legacy(conn: &Connection, thread_id: &str) -> rusqlite::Result<Vec<Value>> {
    let mut segments = tui_threads::legacy_segments(conn, thread_id)?;
    segments.sort_by_key(|segment| (seq_of(segment), created_of(segment)));
    Ok(segments)
}

fn first_segment(conn: &Connection, thread_id: &str) -> rusqlite::Result<Option<Value>> {
    if row_count(conn, thread_id)? == 0 {
        return Ok(sorted_legacy(conn, thread_id)?.into_iter().next());
    }
    let raw: Option<String> = conn
        .query_row(FIRST_ROW, [thread_id], |row| row.get(0))
        .optional()?;
    Ok(raw.and_then(|raw| serde_json::from_str(&raw).ok()))
}

/// 全部轮次的起点，按序号升序。
pub(super) fn starts_on(conn: &Connection, thread_id: &str) -> rusqlite::Result<Vec<TurnStart>> {
    let raw = thread_paging::user_message_source(conn, thread_id)?;
    let summaries = thread_paging::user_message_summaries(&raw)
        .map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))?;
    let mut starts: Vec<TurnStart> = summaries
        .into_iter()
        .map(|message| TurnStart {
            turn_id: message.turn_id,
            seq: message.seq_no,
            at: message.created_at,
            content: message.content,
            model_key: message.model_key,
            origin: message.origin,
        })
        .collect();
    // 同一 turnId 相邻的几个用户段算一轮，留第一段（同 bridgeTurns.ts `turnStarts`）。
    starts.dedup_by(|later, first| !later.turn_id.is_empty() && later.turn_id == first.turn_id);
    if let Some(first) = first_segment(conn, thread_id)? {
        let earlier = starts
            .first()
            .is_none_or(|start| seq_of(&first) < start.seq);
        if !is_user_segment(&first) && earlier {
            starts.insert(0, lead_turn(&first));
        }
    }
    Ok(starts)
}

/// 序号落在 `[from_seq, to_seq)` 的段（读序）；`to_seq` 为 `None` 时取到末尾。
pub(super) fn segments_on(
    conn: &Connection,
    thread_id: &str,
    from_seq: i64,
    to_seq: Option<i64>,
) -> rusqlite::Result<Vec<Value>> {
    if row_count(conn, thread_id)? == 0 {
        let mut segments = sorted_legacy(conn, thread_id)?;
        segments.retain(|segment| {
            let seq = seq_of(segment);
            seq >= from_seq && to_seq.is_none_or(|end| seq < end)
        });
        return Ok(segments);
    }
    let mut statement = conn.prepare_cached(RANGE_ROWS)?;
    let rows = statement
        .query_map(params![thread_id, from_seq, to_seq], |row| {
            row.get::<_, String>(0)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows
        .iter()
        .filter_map(|row| serde_json::from_str(row).ok())
        .collect())
}

/// 一条对话全部轮次的起点；对话不存在为 `None`。
pub(crate) async fn load_starts(
    state: &AppState,
    thread_id: &str,
) -> Result<Option<Vec<TurnStart>>, SerializableError> {
    let id = thread_id.to_owned();
    with_thread_db(state, "turn_pages.starts.join", move |conn| {
        let thread =
            thread_db::get_thread(conn, &id).map_err(|e| thread_err("turn_pages.thread", e))?;
        if thread.is_none() {
            return Ok(None);
        }
        starts_on(conn, &id)
            .map(Some)
            .map_err(|e| thread_err("turn_pages.starts", e))
    })
    .await
}

/// 一段序号区间里的段（见 [`segments_on`]）。
pub(crate) async fn load_segments(
    state: &AppState,
    thread_id: &str,
    from_seq: i64,
    to_seq: Option<i64>,
) -> Result<Vec<Value>, SerializableError> {
    let id = thread_id.to_owned();
    with_thread_db(state, "turn_pages.segments.join", move |conn| {
        segments_on(conn, &id, from_seq, to_seq).map_err(|e| thread_err("turn_pages.segments", e))
    })
    .await
}

#[cfg(test)]
#[path = "turn_pages_read_tests.rs"]
mod tests;
