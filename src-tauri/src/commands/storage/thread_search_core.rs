//! 对话全文搜索核心（不挂 gui）：GUI 命令 [`super::thread_search`] 与终端桥 `threads.search` 共用，
//! 两边结果逐条一致（同一条 SQL、同一套命中顺序：标题 → 摘要 → 正文）。
//!
//! 标题或摘要已命中就不读正文，逐段正文按读序找到第一处即停，无需先拼接整条对话。
//! 某条标题命中的对话正文损坏时，旧实现整次搜索报错，现在照常返回（见 `thread_search_core_tests`）。

use crate::commands::error::CommandResult;
use crate::state::AppState;
use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;

use super::conversations_support::with_thread_db;
use super::types::{thread_err, ThreadInfo};

/// 一次搜索最多返回的条数（GUI 固定用这个值，终端可以要得更少）。
pub(crate) const THREAD_SEARCH_RESULT_LIMIT: usize = 200;
pub(super) static SEARCHABLE_SEG_TYPES: std::sync::LazyLock<Vec<&'static str>> =
    std::sync::LazyLock::new(|| {
        serde_json::from_str(include_str!("searchable_segments.json"))
            .expect("invalid searchable segment contract")
    });
type BodyMatch = Option<(String, Option<String>)>;
const SNIPPET_MAX_CHARS: usize = 120;
const MATCHED_FIELD_TITLE: &str = "title";
const MATCHED_FIELD_SUMMARY: &str = "summary";
const MATCHED_FIELD_CONTENT: &str = "content";
const SEG_ID_KEY: &str = "id";
const SEG_TYPE_KEY: &str = "segType";
const SEG_CONTENT_KEY: &str = "content";
const LEGACY_ROLE_KEY: &str = "role";
const LEGACY_VISIBLE_ROLES: &[&str] = &["user", "assistant"];
const SEARCH_SQL: &str = "SELECT t.id, t.title, t.created_at, t.updated_at, t.is_pinned, t.msg_count, t.token_count, t.summary, t.workspace_uuid, t.meta_json, t.usage_segment_id, t.mode_signature, t.archived_at \
     FROM thread t \
     WHERE t.is_hidden = 0 \
     ORDER BY t.is_pinned DESC, t.updated_at DESC";

#[derive(Serialize, specta::Type)]
pub struct ThreadSearchHit {
    pub id: String,
    pub title: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub is_pinned: bool,
    pub msg_count: i64,
    pub token_count: i64,
    pub summary: Option<String>,
    pub workspace_uuid: Option<String>,
    pub snippet: Option<String>,
    pub matched_field: String,
    pub segment_id: Option<String>,
    /// 归档时间（毫秒）；搜索结果据此标「已归档」（0.4.7）。
    pub archived_at: Option<i64>,
}

impl ThreadSearchHit {
    fn from_info(
        info: &ThreadInfo,
        matched_field: &str,
        snippet: Option<String>,
        segment_id: Option<String>,
    ) -> Self {
        Self {
            id: info.id.clone(),
            title: info.title.clone(),
            created_at: info.created_at,
            updated_at: info.updated_at,
            is_pinned: info.is_pinned,
            msg_count: info.msg_count,
            token_count: info.token_count,
            summary: info.summary.clone(),
            workspace_uuid: info.workspace_uuid.clone(),
            snippet,
            matched_field: matched_field.to_string(),
            segment_id,
            archived_at: info.archived_at,
        }
    }
}

/// 搜索全部可见对话（含已归档）。`query` 去首尾空白后为空时返回空列表；`limit` 收进 `1..=200`。
pub(crate) async fn search(
    state: &AppState,
    query: &str,
    limit: usize,
) -> CommandResult<Vec<ThreadSearchHit>> {
    let normalized = query.trim();
    if normalized.is_empty() {
        return Ok(Vec::new());
    }
    let query_lower = normalized.to_lowercase();
    let limit = limit.clamp(1, THREAD_SEARCH_RESULT_LIMIT);
    with_thread_db(state, "thread_search.join", move |conn| {
        let started = std::time::Instant::now();
        let mut body_reads = 0usize;
        let hits = search_threads_with(conn, &query_lower, limit, |conn, id| {
            body_reads += 1;
            first_body_match(conn, id, &query_lower)
        })?;
        tracing::debug!(
            body_reads,
            hits = hits.len(),
            elapsed_ms = started.elapsed().as_millis() as u64,
            "thread search projection"
        );
        Ok(hits)
    })
    .await
}

/// 按 GUI 的顺序逐条匹配；`read_content` 只在标题和摘要都没命中时才调用。
fn search_threads_with<R>(
    conn: &Connection,
    query_lower: &str,
    limit: usize,
    mut read_content: R,
) -> CommandResult<Vec<ThreadSearchHit>>
where
    R: FnMut(&Connection, &str) -> rusqlite::Result<BodyMatch>,
{
    let mut stmt = conn
        .prepare(SEARCH_SQL)
        .map_err(|e| thread_err("thread_search.prepare", e))?;
    // 列顺序与 `thread_db::row_to_thread` 的下标一致（见 `thread_db/row.rs`）。
    let rows = stmt
        .query_map([], super::thread_db::row_to_thread)
        .map_err(|e| thread_err("thread_search.query_map", e))?;
    let mut hits = Vec::new();
    for row in rows {
        let info = row.map_err(|e| thread_err("thread_search.row", e))?;
        if let Some(hit) = match_thread(conn, &info, query_lower, &mut read_content)? {
            hits.push(hit);
        }
        if hits.len() >= limit {
            break;
        }
    }
    Ok(hits)
}

fn match_thread<R>(
    conn: &Connection,
    info: &ThreadInfo,
    query_lower: &str,
    read_content: &mut R,
) -> CommandResult<Option<ThreadSearchHit>>
where
    R: FnMut(&Connection, &str) -> rusqlite::Result<BodyMatch>,
{
    if let Some(snippet) = build_snippet(&info.title, query_lower) {
        return Ok(Some(ThreadSearchHit::from_info(
            info,
            MATCHED_FIELD_TITLE,
            Some(snippet),
            None,
        )));
    }
    if let Some(summary) = info.summary.as_ref() {
        if let Some(snippet) = build_snippet(summary, query_lower) {
            return Ok(Some(ThreadSearchHit::from_info(
                info,
                MATCHED_FIELD_SUMMARY,
                Some(snippet),
                None,
            )));
        }
    }
    let content =
        read_content(conn, &info.id).map_err(|e| thread_err("thread_search.content", e))?;
    Ok(content.map(|(snippet, segment_id)| {
        ThreadSearchHit::from_info(info, MATCHED_FIELD_CONTENT, Some(snippet), segment_id)
    }))
}

fn first_body_match(conn: &Connection, id: &str, needle: &str) -> rusqlite::Result<BodyMatch> {
    let mut stmt = conn.prepare_cached(
        "SELECT content_json FROM segment_row WHERE thread_id = ?1 ORDER BY seq_no, created_at_ms, ord",
    )?;
    let mut rows = stmt.query([id])?;
    let mut any = false;
    while let Some(row) = rows.next()? {
        any = true;
        let raw = row
            .get_ref(0)?
            .as_str()
            .map_err(|_| rusqlite::Error::InvalidQuery)?;
        let Ok(segment) = serde_json::from_str::<Value>(raw) else {
            return Ok(None);
        };
        if let Some(hit) = match_segment(&segment, needle) {
            return Ok(Some(hit));
        }
    }
    if any {
        return Ok(None);
    }
    let legacy = crate::storage::db::thread_content::read(conn, id)?;
    Ok(legacy
        .as_deref()
        .and_then(|raw| find_content_match(raw, needle)))
}

fn build_snippet(source: &str, query_lower: &str) -> Option<String> {
    let source_lower = source.to_lowercase();
    let hit_byte_index = source_lower.find(query_lower)?;
    let mut source_chars = source.chars();
    let prefix_chars = SNIPPET_MAX_CHARS / 2;
    let start_char = source_lower[..hit_byte_index].chars().count();
    let from = start_char.saturating_sub(prefix_chars);
    let mut snippet: String = source_chars
        .by_ref()
        .skip(from)
        .take(SNIPPET_MAX_CHARS)
        .collect();
    if from > 0 {
        snippet = format!("...{}", snippet);
    }
    if source_chars.next().is_some() {
        snippet = format!("{}...", snippet);
    }
    Some(snippet)
}

fn find_content_match(content_json: &str, query_lower: &str) -> Option<(String, Option<String>)> {
    let parsed: Value = serde_json::from_str(content_json).ok()?;
    parsed
        .as_array()?
        .iter()
        .find_map(|row| match_segment(row, query_lower))
}

fn match_segment(segment: &Value, needle: &str) -> BodyMatch {
    let kind = segment
        .get(SEG_TYPE_KEY)
        .and_then(Value::as_str)
        .unwrap_or_default();
    let role = segment
        .get(LEGACY_ROLE_KEY)
        .and_then(Value::as_str)
        .unwrap_or_default();
    if !(SEARCHABLE_SEG_TYPES.contains(&kind)
        || (kind.is_empty() && LEGACY_VISIBLE_ROLES.contains(&role)))
    {
        return None;
    }
    let snippet = build_snippet(segment.get(SEG_CONTENT_KEY)?.as_str()?, needle)?;
    let id = segment
        .get(SEG_ID_KEY)
        .and_then(Value::as_str)
        .map(str::to_owned);
    Some((snippet, id))
}

#[cfg(test)]
#[path = "thread_search_core_tests.rs"]
mod tests;
