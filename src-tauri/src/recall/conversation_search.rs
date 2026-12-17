//! 对话检索：FTS 命中优先，不足时用子串匹配补齐。
//!
//! 索引用 FTS5 默认 `unicode61` 分词，连续的中文会被当成一个整词，单靠 MATCH
//! 几乎搜不到中文片段；模型又习惯传空格分隔的多个关键词。所以查询先拆词、
//! 按"任一词命中"走 FTS（bm25 排序，命中词越多越靠前），再用子串匹配补上 FTS
//! 漏掉的记录。

use rusqlite::{params_from_iter, types::Value as SqlValue, Connection};
use std::collections::HashSet;

use super::{index_error, parse_visible_role, RECALL_RESULT_LIMIT_EXCEEDED};
use crate::recall::generated_contract::{ConversationSearchHit, SCHEMA_VERSION};

const MAX_RESULTS: usize = 20;
const MAX_TERMS: usize = 8;
const SNIPPET_CONTEXT_CHARS: usize = 40;

const HIT_COLUMNS: &str = "f.thread_id, t.title, CAST(t.updated_at AS INTEGER),
    f.workspace_uuid, f.segment_id, f.role";
const HIT_FILTERS: &str = "(?2 IS NULL OR f.workspace_uuid = ?2)
    AND t.is_hidden = 0
    AND (?3 IS NULL OR CAST(t.updated_at AS INTEGER) < ?3)
    AND (?4 IS NULL OR CAST(t.updated_at AS INTEGER) > ?4)";

pub fn search(
    conn: &Connection,
    workspace_uuid: Option<&str>,
    query: &str,
    limit: usize,
    before: Option<i64>,
    after: Option<i64>,
) -> Result<Vec<ConversationSearchHit>, String> {
    let terms = query_terms(query);
    if terms.is_empty() {
        return Ok(Vec::new());
    }
    if limit == 0 || limit > MAX_RESULTS {
        return Err(format!(
            "{RECALL_RESULT_LIMIT_EXCEEDED}: limit must be between 1 and {MAX_RESULTS}"
        ));
    }
    let filters = Filters {
        workspace_uuid,
        before,
        after,
    };
    let mut hits = fts_hits(conn, &terms, &filters, limit)?;
    if hits.len() < limit {
        let mut seen: HashSet<(String, String)> = hits
            .iter()
            .map(|hit| (hit.thread_id.clone(), hit.segment_id.clone()))
            .collect();
        for hit in substring_hits(conn, &terms, &filters, limit + hits.len())? {
            if hits.len() >= limit {
                break;
            }
            if seen.insert((hit.thread_id.clone(), hit.segment_id.clone())) {
                hits.push(hit);
            }
        }
    }
    Ok(hits)
}

struct Filters<'a> {
    workspace_uuid: Option<&'a str>,
    before: Option<i64>,
    after: Option<i64>,
}

impl Filters<'_> {
    fn params(&self, first: SqlValue, limit: usize) -> Vec<SqlValue> {
        vec![
            first,
            self.workspace_uuid
                .map_or(SqlValue::Null, |value| SqlValue::Text(value.to_string())),
            self.before.map_or(SqlValue::Null, SqlValue::Integer),
            self.after.map_or(SqlValue::Null, SqlValue::Integer),
            SqlValue::Integer(limit as i64),
        ]
    }
}

/// 按空白拆词并去重；ASCII 统一小写，与 SQLite `lower()` 只处理 ASCII 的语义一致。
fn query_terms(query: &str) -> Vec<String> {
    let mut terms: Vec<String> = Vec::new();
    for term in query.split_whitespace() {
        let term = term.to_ascii_lowercase();
        if !terms.contains(&term) {
            terms.push(term);
        }
        if terms.len() == MAX_TERMS {
            break;
        }
    }
    terms
}

fn fts_hits(
    conn: &Connection,
    terms: &[String],
    filters: &Filters<'_>,
    limit: usize,
) -> Result<Vec<ConversationSearchHit>, String> {
    let fts_query = terms
        .iter()
        .map(|term| format!("\"{}\"", term.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" OR ");
    let sql = format!(
        "SELECT {HIT_COLUMNS},
                snippet(conversation_visible_fts, 4, '<mark>', '</mark>', '…', 24)
         FROM conversation_visible_fts f
         JOIN thread t ON t.id = f.thread_id
         WHERE conversation_visible_fts MATCH ?1 AND {HIT_FILTERS}
         ORDER BY rank, CAST(t.updated_at AS INTEGER) DESC
         LIMIT ?5"
    );
    let mut stmt = conn.prepare(&sql).map_err(index_error)?;
    let rows = stmt
        .query_map(
            params_from_iter(filters.params(SqlValue::Text(fts_query), limit)),
            |row| hit_from_row(row, row.get(6)?),
        )
        .map_err(index_error)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(index_error)
}

fn substring_hits(
    conn: &Connection,
    terms: &[String],
    filters: &Filters<'_>,
    limit: usize,
) -> Result<Vec<ConversationSearchHit>, String> {
    let score = (0..terms.len())
        .map(|index| format!("(instr(lower(f.content), ?{}) > 0)", index + 6))
        .collect::<Vec<_>>()
        .join(" + ");
    let sql = format!(
        "SELECT {HIT_COLUMNS}, f.content, ({score}) AS score
         FROM conversation_visible_fts f
         JOIN thread t ON t.id = f.thread_id
         WHERE {HIT_FILTERS} AND ({score}) > 0
         ORDER BY score DESC, CAST(t.updated_at AS INTEGER) DESC
         LIMIT ?5"
    );
    let mut values = filters.params(SqlValue::Null, limit);
    values.extend(terms.iter().cloned().map(SqlValue::Text));
    let mut stmt = conn.prepare(&sql).map_err(index_error)?;
    let rows = stmt
        .query_map(params_from_iter(values), |row| {
            let content: String = row.get(6)?;
            hit_from_row(row, substring_snippet(&content, terms))
        })
        .map_err(index_error)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(index_error)
}

fn hit_from_row(
    row: &rusqlite::Row<'_>,
    snippet: String,
) -> rusqlite::Result<ConversationSearchHit> {
    Ok(ConversationSearchHit {
        schema_version: SCHEMA_VERSION,
        thread_id: row.get(0)?,
        title: row.get(1)?,
        updated_at: row.get(2)?,
        workspace_uuid: row.get(3)?,
        segment_id: row.get(4)?,
        role: parse_visible_role(row.get::<_, String>(5)?)?,
        snippet,
    })
}

/// 以第一个命中词为中心截取片段并用 `<mark>` 标出所有命中词，格式与 FTS `snippet()` 对齐。
fn substring_snippet(content: &str, terms: &[String]) -> String {
    // ASCII 小写不改变字节长度，所以 `lower` 上的偏移可以直接用于 `content`。
    let lower = content.to_ascii_lowercase();
    let first = terms
        .iter()
        .filter_map(|term| lower.find(term.as_str()))
        .min()
        .unwrap_or(0);
    let first_char = content[..first].chars().count();
    let start_char = first_char.saturating_sub(SNIPPET_CONTEXT_CHARS);
    let total_chars = content.chars().count();
    let end_char = (first_char + SNIPPET_CONTEXT_CHARS * 2).min(total_chars);
    let byte_at = |char_index: usize| {
        content
            .char_indices()
            .nth(char_index)
            .map_or(content.len(), |(byte, _)| byte)
    };
    let (start, end) = (byte_at(start_char), byte_at(end_char));
    let window = &content[start..end];
    let window_lower = &lower[start..end];

    let mut sorted: Vec<&str> = terms.iter().map(String::as_str).collect();
    sorted.sort_by_key(|term| std::cmp::Reverse(term.len()));
    let mut out = String::with_capacity(window.len() + 16);
    if start > 0 {
        out.push('…');
    }
    let mut index = 0;
    while index < window.len() {
        if let Some(term) = sorted
            .iter()
            .find(|term| window_lower[index..].starts_with(**term))
        {
            out.push_str("<mark>");
            out.push_str(&window[index..index + term.len()]);
            out.push_str("</mark>");
            index += term.len();
            continue;
        }
        let ch = window[index..].chars().next().unwrap_or_default();
        out.push(ch);
        index += ch.len_utf8().max(1);
    }
    if end < content.len() {
        out.push('…');
    }
    out
}

#[cfg(test)]
#[path = "conversation_search_tests.rs"]
mod tests;
