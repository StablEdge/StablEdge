//! recall `conversation get` 给进度段输出角色 `assistant_progress`（规则见 `final_reply.rs`）。
//!
//! 只改 get / 分页读取的输出角色：FTS 索引、检索命中（`ConversationSearchHit.role`）与搜索白名单
//! 都不动，所以检索仍只会返回 `user` / `assistant_final`。段 id（含 `<role>-<下标>` 兜底 id）不变。
//!
//! - 旧格式（整段数组一行）按 segment_ids 读取：整条线程正文已整读进内存，整体推导一次。
//! - 逐段行格式（分页读取与按 segment_ids 读取）：从本批最早的一段正文起按顺序有界扫描（`row_scan.rs`），
//!   只取轻量字段（turnId / segType / modelIterationId），本批的正文段都扫到后遇到新的用户回合即停；
//!   旧格式整读后整体推导。
//!
//! 分页只往后看：同一迭代的 tool_call 与旧数据的「之后还有 tool_call」都在正文段之后。

use std::collections::HashSet;

use rusqlite::{params_from_iter, types::Value as SqlValue, Connection, OptionalExtension};
use serde_json::Value;

use super::conversation::{VisibleConversationSegment, RECALL_INDEX_UNAVAILABLE};
use super::final_reply::{
    interim_flags, is_turn_of_stream, stream_root, SegmentFacts, PROGRESS_ROLE,
};
use super::row_scan::{key_lt, scan_rows, ScanBudget, ScanQuery, ORDER_FORWARD, ROW_KEY};

/// `visible_segment` 给正文段的角色；只有它可能改成进度角色。
const TEXT_ROLE: &str = "assistant_final";
const USER_SEG_TYPE: &str = "user";

fn index_error(error: rusqlite::Error) -> String {
    format!("{RECALL_INDEX_UNAVAILABLE}: {error}")
}

fn mark_if(segment: &mut VisibleConversationSegment, interim: bool) {
    if interim && segment.role == TEXT_ROLE {
        segment.role = PROGRESS_ROLE.to_string();
    }
}

fn flags_of(items: &[Value]) -> Vec<bool> {
    let facts: Vec<SegmentFacts<'_>> = items.iter().map(SegmentFacts::from_value).collect();
    interim_flags(&facts)
}

/// 整条线程正文 `content_json` 投影成可见段（`project` 即 `visible_segment`），并标出进度段。
pub fn with_progress(
    content_json: &str,
    project: impl Fn(usize, &Value) -> Option<VisibleConversationSegment>,
) -> Vec<VisibleConversationSegment> {
    let Ok(Value::Array(items)) = serde_json::from_str::<Value>(content_json) else {
        return Vec::new();
    };
    let flags = flags_of(&items);
    items
        .iter()
        .enumerate()
        .filter_map(|(index, item)| {
            let mut segment = project(index, item)?;
            mark_if(&mut segment, flags[index]);
            Some(segment)
        })
        .collect()
}

/// 分页读取的一页（`index` 为游标）标出进度段。
pub fn mark_page(
    conn: &Connection,
    thread_id: &str,
    mut segments: Vec<VisibleConversationSegment>,
) -> Result<Vec<VisibleConversationSegment>, String> {
    let ords: Vec<i64> = segments
        .iter()
        .filter(|segment| segment.role == TEXT_ROLE)
        .filter_map(|segment| segment.index)
        .collect();
    if ords.is_empty() {
        return Ok(segments);
    }
    let interim = match row_interim(conn, thread_id, &ords) {
        Ok(Some(interim)) => interim,
        Ok(None) => legacy_interim(conn, thread_id)?,
        Err(error) if crate::storage::db::thread_content::is_missing_table(&error) => {
            legacy_interim(conn, thread_id)?
        }
        Err(error) => return Err(index_error(error)),
    };
    for segment in &mut segments {
        let flagged = segment.index.is_some_and(|index| interim.contains(&index));
        mark_if(segment, flagged);
    }
    Ok(segments)
}

/// 旧格式：游标就是数组下标。
fn legacy_interim(conn: &Connection, thread_id: &str) -> Result<HashSet<i64>, String> {
    let content_json = crate::storage::db::thread_content::read(conn, thread_id)
        .map_err(index_error)?
        .unwrap_or_default();
    let Ok(Value::Array(items)) = serde_json::from_str::<Value>(&content_json) else {
        return Ok(HashSet::new());
    };
    Ok(flags_of(&items)
        .into_iter()
        .enumerate()
        .filter(|(_, interim)| *interim)
        .filter_map(|(index, _)| i64::try_from(index).ok())
        .collect())
}

/// 判定只用到的轻量字段 `(turnId, segType, modelIterationId)`；正文不是 JSON 对象时全空。
fn light_fields(content: &str) -> (String, String, Option<String>) {
    let Ok(value) = serde_json::from_str::<Value>(content) else {
        return Default::default();
    };
    let text = |key: &str| value.get(key).and_then(Value::as_str).map(str::to_owned);
    (
        text("turnId").unwrap_or_default(),
        text("segType").unwrap_or_default(),
        text("modelIterationId"),
    )
}

/// 本页最早一段正文的排序键（NULL 最小，与 `ORDER BY` 升序一致）起往后扫，经 `row_scan.rs` 有界扫描：
/// 线程正在跑、后面还没有新的用户回合时不再一直扫到线程末尾。超过单行上限的行（几乎都是工具结果）
/// 不读正文、按无判定字段处理；预算用完就按已扫到的段判定，没判到的正文段保持 `assistant_final`。
/// 返回 `None` 表示这些游标在逐段行里都不存在（线程仍是旧格式）。
fn row_interim(
    conn: &Connection,
    thread_id: &str,
    ords: &[i64],
) -> rusqlite::Result<Option<HashSet<i64>>> {
    let placeholders = (0..ords.len())
        .map(|offset| format!("?{}", offset + 2))
        .collect::<Vec<_>>()
        .join(", ");
    let mut params = vec![SqlValue::Text(thread_id.to_owned())];
    params.extend(ords.iter().map(|&ord| SqlValue::Integer(ord)));
    let start: Option<[SqlValue; 3]> = conn
        .query_row(
            &format!(
                "SELECT seq_no, created_at_ms, ord FROM segment_row
                 WHERE thread_id = ?1 AND ord IN ({placeholders})
                 ORDER BY seq_no, created_at_ms, ord LIMIT 1"
            ),
            params_from_iter(params),
            |row| Ok([row.get(0)?, row.get(1)?, row.get(2)?]),
        )
        .optional()?;
    let Some(start) = start else {
        return Ok(None);
    };
    let query = ScanQuery {
        thread_id,
        condition: format!(" AND NOT {}", key_lt(ROW_KEY, ["?2", "?3", "?4"])),
        params: start.to_vec(),
        order: ORDER_FORWARD,
    };
    let wanted: HashSet<i64> = ords.iter().copied().collect();
    let mut pending = wanted.len();
    let mut roots: Vec<String> = Vec::new();
    let mut scanned: Vec<(i64, String, String, Option<String>)> = Vec::new();
    scan_rows(conn, query, ScanBudget::DEFAULT, |ord, content| {
        let (turn_id, seg_type, iteration) = content.map(light_fields).unwrap_or_default();
        let new_user_turn = seg_type == USER_SEG_TYPE
            && !roots.iter().any(|root| turn_id.starts_with(root.as_str()));
        if pending == 0 && new_user_turn {
            return false;
        }
        if wanted.contains(&ord) {
            pending -= 1;
            let root = stream_root(&turn_id).to_string();
            if !root.is_empty() && !roots.contains(&root) {
                roots.push(root);
            }
        }
        scanned.push((ord, turn_id, seg_type, iteration));
        true
    })?;
    if pending == wanted.len() {
        return Ok(None);
    }
    let facts: Vec<SegmentFacts<'_>> = scanned
        .iter()
        .map(|(_, turn_id, seg_type, iteration)| SegmentFacts {
            turn_id: turn_id.as_str(),
            seg_type: seg_type.as_str(),
            iteration: iteration.as_deref(),
            // 只取轻量字段：本页的正文段都是非空正文，其余段的 has_text 不参与判定。
            has_text: true,
        })
        .collect();
    let flags = interim_flags(&facts);
    Ok(Some(
        scanned
            .iter()
            .zip(flags)
            .filter(|((ord, turn_id, ..), interim)| {
                *interim
                    && wanted.contains(ord)
                    && roots.iter().any(|root| is_turn_of_stream(turn_id, root))
            })
            .map(|((ord, ..), _)| *ord)
            .collect(),
    ))
}

#[cfg(test)]
#[path = "final_reply_recall_tests.rs"]
mod tests;
