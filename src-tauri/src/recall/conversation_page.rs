//! `conversation(action="get")` 不带 `segment_ids` 时的分页读取。
//!
//! 游标是段在 `segment_row` 里的行号 `ord`（主键的一部分，段写入后不变）；返回的每段带
//! `index` = 该值。顺序与正文读取一致，按 `(seq_no, created_at_ms, ord)`（NULL 最小）。
//! `before=X` 取排在 X 之前的段，`after=X` 取排在 X 之后的段；两者都不给时取最近的段。
//!
//! 可见性与 [`super::get`] 同一口径：线程须未隐藏，段只收 user / assistant_final 的非空正文
//! （[`super::visible_segment`]；索引补建探测用的 SQL 版是 [`visible_content_sql`]），工具调用前的进度话改报
//! `assistant_progress`（`recall/final_reply_recall.rs`）；system、工具、流式中的段不会出现，游标指向它们也只能当位置用。
//!
//! 逐段行格式经 `row_scan.rs` 按索引顺序有界扫描：过大的行（工具结果）不读正文，行数与字节预算用完就停，
//! 返回已找到的段、`has_more` 与指向扫到位置的游标（`scan_limited=true`），不把整条线程读进内存。只有仍是
//! v48 旧格式（整段 JSON 一行）的线程才整读后切片，游标取数组下标（与迁移后的 `ord` 相同）。
//!
//! 没有 `id` 的段沿用 `<role>-<下标>` 兜底 id，下标取 `ord`；整读路径取排序后的位置，只在段写入后被重排时两者才不同。

use rusqlite::{types::Value as SqlValue, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

use super::{index_error, visible_segment, VisibleConversationSegment, CONVERSATION_NOT_VISIBLE};
use crate::recall::row_scan::{
    key_lt, scan_rows, ScanBudget, ScanQuery, ORDER_BACKWARD, ORDER_FORWARD, ROW_KEY,
};

/// 不传 `limit` 时返回的段数。与 sidecar `conversation_constants.GET_PAGE_DEFAULT_LIMIT` 一致。
pub const DEFAULT_PAGE_LIMIT: usize = 20;
/// 单页段数上限，超过按上限截断。与 sidecar `conversation_constants.GET_PAGE_MAX_LIMIT` 一致。
pub const MAX_PAGE_LIMIT: usize = 50;
/// `before` / `after` 指向的段在该线程里不存在（已删除或给错了值）。
pub const RECALL_CURSOR_INVALID: &str = "RECALL_CURSOR_INVALID";

/// 线程存在、未隐藏且（给了 workspace 时）属于该项目；否则一律 `CONVERSATION_NOT_VISIBLE`。
/// 按 segment_ids 读取（[`super::get`]）与分页读取共用。
pub(super) fn ensure_visible_thread(
    conn: &Connection,
    workspace_uuid: Option<&str>,
    thread_id: &str,
) -> Result<(), String> {
    conn.query_row(
        "SELECT 1 FROM thread t
         WHERE t.id = ?1
           AND (?2 IS NULL OR COALESCE(t.workspace_uuid, '') = ?2)
           AND t.is_hidden = 0",
        rusqlite::params![thread_id, workspace_uuid],
        |_| Ok(()),
    )
    .map_err(|_| format!("{CONVERSATION_NOT_VISIBLE}: thread is not visible"))
}

/// JSON 段对象 `value` 会被 [`visible_segment`] 收录的 SQL 条件（二者须保持一致）；
/// 索引补建探测（`pending_visible_content`）也用它。
pub(super) fn visible_content_sql(value: &str) -> String {
    format!(
        "json_type({value}, '$.content') = 'text'
          AND trim(json_extract({value}, '$.content'), ' ' || char(9, 10, 13)) <> ''
          AND (json_extract({value}, '$.segType') IN ('user', 'assistant_final')
               OR (COALESCE(json_extract({value}, '$.segType'), '') = ''
                   AND json_extract({value}, '$.role') IN ('user', 'assistant')))"
    )
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PageRequest {
    pub limit: Option<usize>,
    pub before: Option<i64>,
    pub after: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PageDirection {
    /// 从 `before`（或最新）往前翻；只给 `after` 以外的情况都是这个方向。
    Backward,
    /// 只给了 `after`：从它往后翻。
    Forward,
}

#[derive(Debug, Clone, Serialize)]
pub struct ConversationPage {
    /// 本页的段，始终按时间正序。
    pub segments: Vec<VisibleConversationSegment>,
    /// 沿 `direction` 还有没返回的段（超出 limit，或正文总字数预算用完）。
    pub has_more: bool,
    pub direction: PageDirection,
    /// 往前继续翻时传给 `before` 的值（`direction=backward` 且 `has_more` 时才有）。
    pub next_before: Option<i64>,
    /// 往后继续翻时传给 `after` 的值（`direction=forward` 且 `has_more` 时才有）。
    pub next_after: Option<i64>,
    /// 实际生效的 limit（截断后）。
    pub limit: usize,
    /// 本次扫描预算（`row_scan.rs`）用完而提前停下：本页可能不满 limit 甚至为空，但 `has_more`
    /// 为真、游标指向扫到的位置，接着翻即可。没用完时不输出。
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub scan_limited: bool,
}

/// 按翻页方向排列的候选段，以及预算用完时最后扫过的那一行（续翻从它之后接着扫）。
struct Candidates {
    segments: Vec<VisibleConversationSegment>,
    stopped_after: Option<i64>,
}

pub fn effective_limit(limit: Option<usize>) -> usize {
    limit.unwrap_or(DEFAULT_PAGE_LIMIT).clamp(1, MAX_PAGE_LIMIT)
}

pub fn get_page(
    conn: &Connection,
    workspace_uuid: Option<&str>,
    thread_id: &str,
    request: PageRequest,
) -> Result<ConversationPage, String> {
    get_page_with_budget(
        conn,
        workspace_uuid,
        thread_id,
        request,
        ScanBudget::DEFAULT,
    )
}

pub(super) fn get_page_with_budget(
    conn: &Connection,
    workspace_uuid: Option<&str>,
    thread_id: &str,
    request: PageRequest,
    budget: ScanBudget,
) -> Result<ConversationPage, String> {
    ensure_visible_thread(conn, workspace_uuid, thread_id)?;
    let limit = effective_limit(request.limit);
    let direction = if request.after.is_some() && request.before.is_none() {
        PageDirection::Forward
    } else {
        PageDirection::Backward
    };
    let fetch = limit + 1;
    let Candidates {
        segments,
        stopped_after,
    } = if has_rows(conn, thread_id)? {
        row_candidates(conn, thread_id, request, direction, fetch, budget)?
    } else {
        Candidates {
            segments: legacy_candidates(conn, thread_id, request, direction, fetch)?,
            stopped_after: None,
        }
    };
    let fetched = crate::recall::final_reply_recall::mark_page(conn, thread_id, segments)?;
    Ok(assemble(fetched, direction, limit, stopped_after))
}

pub(super) fn has_rows(conn: &Connection, thread_id: &str) -> Result<bool, String> {
    match conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM segment_row WHERE thread_id = ?1)",
        [thread_id],
        |row| row.get(0),
    ) {
        Err(error) if crate::storage::db::thread_content::is_missing_table(&error) => Ok(false),
        other => other.map_err(index_error),
    }
}

fn cursor_error(cursor: i64) -> String {
    format!("{RECALL_CURSOR_INVALID}: segment index {cursor} does not exist in this thread")
}

/// 游标行的排序键 `(seq_no, created_at_ms, ord)`。
fn row_key(conn: &Connection, thread_id: &str, cursor: i64) -> Result<[SqlValue; 3], String> {
    conn.query_row(
        "SELECT seq_no, created_at_ms, ord FROM segment_row WHERE thread_id = ?1 AND ord = ?2",
        rusqlite::params![thread_id, cursor],
        |row| Ok([row.get(0)?, row.get(1)?, row.get(2)?]),
    )
    .optional()
    .map_err(index_error)?
    .ok_or_else(|| cursor_error(cursor))
}

fn row_candidates(
    conn: &Connection,
    thread_id: &str,
    request: PageRequest,
    direction: PageDirection,
    fetch: usize,
    budget: ScanBudget,
) -> Result<Candidates, String> {
    let mut condition = String::new();
    let mut params: Vec<SqlValue> = Vec::new();
    for (cursor, row_is_before_cursor) in [(request.before, true), (request.after, false)] {
        let Some(cursor) = cursor else { continue };
        let key = row_key(conn, thread_id, cursor)?;
        // `?1` 是 thread_id（由 `scan_rows` 绑定），游标键的占位符从 `?2` 起。
        let base = params.len() + 2;
        let (seq, created, ord) = (
            format!("?{base}"),
            format!("?{}", base + 1),
            format!("?{}", base + 2),
        );
        let cursor_key = [seq.as_str(), created.as_str(), ord.as_str()];
        let cursor_condition = if row_is_before_cursor {
            key_lt(ROW_KEY, cursor_key)
        } else {
            key_lt(cursor_key, ROW_KEY)
        };
        condition.push_str(" AND ");
        condition.push_str(&cursor_condition);
        params.extend(key);
    }
    let query = ScanQuery {
        thread_id,
        condition,
        params,
        order: match direction {
            PageDirection::Forward => ORDER_FORWARD,
            PageDirection::Backward => ORDER_BACKWARD,
        },
    };
    let mut segments = Vec::new();
    let outcome = scan_rows(conn, query, budget, |ord, content| {
        if let Some(segment) = content.and_then(|text| row_segment(ord, text)) {
            segments.push(segment);
        }
        segments.len() < fetch
    })
    .map_err(index_error)?;
    Ok(Candidates {
        segments,
        stopped_after: outcome.stopped_after,
    })
}

/// 一行正文投影成可见段（规则同 [`visible_segment`]），`index` 记为该行的 `ord`。
fn row_segment(ord: i64, content: &str) -> Option<VisibleConversationSegment> {
    let value = serde_json::from_str::<Value>(content).ok()?;
    let mut segment = visible_segment(usize::try_from(ord).ok()?, &value)?;
    segment.index = Some(ord);
    Some(segment)
}

/// 旧格式线程只能整读：解析整个数组后按下标过滤、切片。
fn legacy_candidates(
    conn: &Connection,
    thread_id: &str,
    request: PageRequest,
    direction: PageDirection,
    fetch: usize,
) -> Result<Vec<VisibleConversationSegment>, String> {
    let Some(content_json) =
        crate::storage::db::thread_content::read(conn, thread_id).map_err(index_error)?
    else {
        return match request.before.or(request.after) {
            Some(cursor) => Err(cursor_error(cursor)),
            None => Ok(Vec::new()),
        };
    };
    let items = match serde_json::from_str::<Value>(&content_json) {
        Ok(Value::Array(items)) => items,
        _ => Vec::new(),
    };
    let total = items.len() as i64;
    for cursor in [request.before, request.after].into_iter().flatten() {
        if !(0..total).contains(&cursor) {
            return Err(cursor_error(cursor));
        }
    }
    let mut segments: Vec<VisibleConversationSegment> = items
        .iter()
        .enumerate()
        .filter_map(|(position, item)| {
            let index = position as i64;
            let in_range = request.before.is_none_or(|before| index < before)
                && request.after.is_none_or(|after| index > after);
            let mut segment = visible_segment(position, item).filter(|_| in_range)?;
            segment.index = Some(index);
            Some(segment)
        })
        .collect();
    if direction == PageDirection::Backward {
        segments.reverse();
    }
    segments.truncate(fetch);
    Ok(segments)
}

#[path = "conversation_page_assemble.rs"]
mod page_assemble;
use page_assemble::assemble;

#[cfg(test)]
#[path = "conversation_page_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "conversation_page_budget_tests.rs"]
mod budget_tests;
