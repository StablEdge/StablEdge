use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;
use std::collections::HashMap;

use super::generated_memory_contract::{
    MemoryEntry, MemoryKind, MemoryScope, MemorySource, MEMORY_SHORT_ID_LEN, SCHEMA_VERSION,
};
use super::memory_kind::{parse_kind, short_id};
#[cfg(test)]
pub use super::memory_mutation::{append, forget, forget_if_revision, update, update_if_revision};
pub use super::memory_mutation::{
    append_approved, forget_approved_if_revision, update_approved_if_revision, MemoryChange,
    MemoryDraft, MutationResult,
};
pub use super::memory_mutation_store::MemoryAuditContext;

const MAX_TEXT_BYTES: usize = 25 * 1024;
const MAX_QUERY_BYTES: usize = 500;
const MAX_RESULTS: usize = 20;
const MAX_TAGS: usize = 20;
const MAX_QUERY_TERMS: usize = 16;

/// [`entry_row`] 读取的列，顺序固定；调用方追加的列从下标 [`ENTRY_COLUMN_COUNT`] 开始。
pub(super) const ENTRY_COLUMNS: &str =
    "id,scope,workspace_uuid,text,tags_json,source,source_ref,created_at,updated_at,kind,title";
pub(super) const ENTRY_COLUMN_COUNT: usize = 11;
const ENTRY_COLUMNS_M: &str = "m.id,m.scope,m.workspace_uuid,m.text,m.tags_json,m.source,\
     m.source_ref,m.created_at,m.updated_at,m.kind,m.title";

#[derive(Debug, Clone, Serialize)]
pub struct MemorySearchHit {
    pub entry: MemoryEntry,
    pub short_id: String,
    pub snippet: String,
}

#[allow(clippy::too_many_arguments)]
pub fn search(
    conn: &mut Connection,
    scope: MemoryScope,
    workspace_uuid: Option<&str>,
    query: &str,
    limit: usize,
    tags: &[String],
    kind: Option<MemoryKind>,
) -> Result<Vec<MemorySearchHit>, String> {
    let workspace = workspace_for_scope(scope, workspace_uuid)?;
    let normalized = normalize_query(query)?;
    let tags = normalize_tags(tags)?;
    let limit = limit.clamp(1, MAX_RESULTS);
    let scope_text = scope_text(scope);
    let fetch_limit = (limit * 5).min(100);
    let mut candidates = Vec::new();
    if !normalized.strict_fts.is_empty() {
        candidates.extend(
            fts_search(
                conn,
                workspace,
                scope_text,
                &normalized.strict_fts,
                fetch_limit,
            )?
            .into_iter()
            .map(|hit| (hit, 0_u8)),
        );
    }
    if normalized.fts_term_count > 1 {
        candidates.extend(
            fts_search(
                conn,
                workspace,
                scope_text,
                &normalized.ranked_fts,
                fetch_limit,
            )?
            .into_iter()
            .map(|hit| (hit, 1_u8)),
        );
    }
    candidates.extend(
        substring_search(conn, workspace, scope_text, &normalized.terms, fetch_limit)?
            .into_iter()
            .map(|hit| (hit, 2_u8)),
    );

    let mut unique = HashMap::<String, (MemorySearchHit, usize, u8, usize)>::new();
    for (sequence, (hit, source_rank)) in candidates.into_iter().enumerate() {
        let matched = matched_term_count(&hit, &normalized.terms);
        unique
            .entry(hit.entry.id.clone())
            .and_modify(|candidate| {
                candidate.1 = candidate.1.max(matched);
                candidate.2 = candidate.2.min(source_rank);
                candidate.3 = candidate.3.min(sequence);
            })
            .or_insert((hit, matched, source_rank, sequence));
    }
    let mut ranked = unique.into_values().collect::<Vec<_>>();
    ranked.sort_by(|left, right| {
        right
            .1
            .cmp(&left.1)
            .then_with(|| left.2.cmp(&right.2))
            .then_with(|| left.3.cmp(&right.3))
            .then_with(|| right.0.entry.updated_at.cmp(&left.0.entry.updated_at))
    });
    Ok(ranked
        .into_iter()
        .map(|candidate| candidate.0)
        .filter(|hit| tags.iter().all(|tag| hit.entry.tags.contains(tag)))
        .filter(|hit| kind.is_none_or(|kind| hit.entry.kind == kind))
        .take(limit)
        .collect())
}

fn fts_search(
    conn: &Connection,
    workspace: Option<&str>,
    scope_text: &str,
    query: &str,
    fetch_limit: usize,
) -> Result<Vec<MemorySearchHit>, String> {
    let (workspace_filter, limit_param) = if workspace.is_some() {
        ("m.workspace_uuid=?3", "?4")
    } else {
        ("m.workspace_uuid IS NULL", "?3")
    };
    let sql = format!(
        "SELECT {ENTRY_COLUMNS_M},snippet(memory_entry_fts,1,'','',' … ',12) \
         FROM memory_entry_fts JOIN memory_entry m ON m.id=memory_entry_fts.id \
         WHERE memory_entry_fts MATCH ?1 AND m.scope=?2 AND {workspace_filter} \
         AND m.deleted_at IS NULL \
         ORDER BY bm25(memory_entry_fts),m.updated_at DESC LIMIT {limit_param}"
    );
    let mut stmt = conn.prepare(&sql).map_err(db_error)?;
    let rows = if let Some(workspace) = workspace {
        stmt.query_map(
            params![query, scope_text, workspace, fetch_limit as i64],
            search_row,
        )
        .map_err(db_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error)?
    } else {
        stmt.query_map(params![query, scope_text, fetch_limit as i64], search_row)
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?
    };
    Ok(rows)
}

/// 按完整 `id` 或 8 位短编号取当前可见的记忆；短编号匹配多条时返回 `MEMORY_SHORT_ID_AMBIGUOUS`。
pub fn get(
    conn: &Connection,
    id: &str,
    workspace_uuid: Option<&str>,
) -> Result<Option<MemoryEntry>, String> {
    const VISIBLE: &str = "deleted_at IS NULL AND \
         ((scope='user' AND workspace_uuid IS NULL) OR (scope='project' AND workspace_uuid=?2))";
    if !is_short_id(id) {
        return conn
            .query_row(
                &format!("SELECT {ENTRY_COLUMNS} FROM memory_entry WHERE id=?1 AND {VISIBLE}"),
                params![id, workspace_uuid],
                entry_row,
            )
            .optional()
            .map_err(db_error);
    }
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {ENTRY_COLUMNS} FROM memory_entry \
             WHERE substr(id,5,{MEMORY_SHORT_ID_LEN})=?1 AND id LIKE 'mem-%' AND {VISIBLE} \
             ORDER BY id LIMIT 6"
        ))
        .map_err(db_error)?;
    let mut matches = stmt
        .query_map(params![id.to_ascii_lowercase(), workspace_uuid], entry_row)
        .map_err(db_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error)?;
    if matches.len() > 1 {
        let candidates = matches
            .iter()
            .map(|entry| entry.id.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        return Err(format!(
            "MEMORY_SHORT_ID_AMBIGUOUS: {id} matches several memories; use a full id: {candidates}"
        ));
    }
    Ok(matches.pop())
}

fn is_short_id(id: &str) -> bool {
    id.len() == MEMORY_SHORT_ID_LEN && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn search_row(row: &Row<'_>) -> rusqlite::Result<MemorySearchHit> {
    let entry = entry_row(row)?;
    Ok(MemorySearchHit {
        short_id: short_id(&entry.id),
        entry,
        snippet: row.get(ENTRY_COLUMN_COUNT)?,
    })
}

fn substring_search(
    conn: &Connection,
    workspace: Option<&str>,
    scope_text: &str,
    terms: &[String],
    fetch_limit: usize,
) -> Result<Vec<MemorySearchHit>, String> {
    use rusqlite::types::Value;

    let mut sql = format!(
        "SELECT {ENTRY_COLUMNS_M},substr(m.text,1,240) FROM memory_entry m WHERE m.scope=? AND "
    );
    if workspace.is_some() {
        sql.push_str("m.workspace_uuid=? AND ");
    } else {
        sql.push_str("m.workspace_uuid IS NULL AND ");
    }
    sql.push_str("m.deleted_at IS NULL AND (");
    for (index, _) in terms.iter().enumerate() {
        if index > 0 {
            sql.push_str(" OR ");
        }
        sql.push_str(
            "(lower(m.text) LIKE ? ESCAPE '\\' OR lower(m.tags_json) LIKE ? ESCAPE '\\' \
             OR lower(m.title) LIKE ? ESCAPE '\\')",
        );
    }
    sql.push_str(") ORDER BY m.updated_at DESC LIMIT ?");

    let mut values = vec![Value::Text(scope_text.to_string())];
    if let Some(workspace) = workspace {
        values.push(Value::Text(workspace.to_string()));
    }
    for term in terms {
        let pattern = format!("%{}%", escape_like(term));
        values.push(Value::Text(pattern.clone()));
        values.push(Value::Text(pattern.clone()));
        values.push(Value::Text(pattern));
    }
    values.push(Value::Integer(fetch_limit as i64));
    let mut statement = conn.prepare(&sql).map_err(db_error)?;
    let rows = statement
        .query_map(rusqlite::params_from_iter(values), search_row)
        .map_err(db_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error)?;
    Ok(rows)
}

fn escape_like(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

fn matched_term_count(hit: &MemorySearchHit, terms: &[String]) -> usize {
    let haystack = format!(
        "{} {} {}",
        hit.entry.title.to_lowercase(),
        hit.entry.text.to_lowercase(),
        hit.entry.tags.join(" ").to_lowercase()
    );
    terms
        .iter()
        .filter(|term| haystack.contains(term.as_str()))
        .count()
}

pub(super) fn entry_row(row: &Row<'_>) -> rusqlite::Result<MemoryEntry> {
    let scope: String = row.get(1)?;
    let source: String = row.get(5)?;
    let tags_json: String = row.get(4)?;
    let kind: String = row.get(9)?;
    Ok(MemoryEntry {
        schema_version: SCHEMA_VERSION,
        id: row.get(0)?,
        scope: if scope == "project" {
            MemoryScope::Project
        } else {
            MemoryScope::User
        },
        kind: parse_kind(&kind).unwrap_or(MemoryKind::Experience),
        workspace_uuid: row.get(2)?,
        title: row.get(10)?,
        text: row.get(3)?,
        tags: serde_json::from_str(&tags_json).unwrap_or_default(),
        source: match source.as_str() {
            "agent" => MemorySource::Agent,
            "conversation" => MemorySource::Conversation,
            _ => MemorySource::User,
        },
        source_ref: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

pub(super) fn workspace_for_scope(
    scope: MemoryScope,
    workspace_uuid: Option<&str>,
) -> Result<Option<&str>, String> {
    match scope {
        MemoryScope::User => Ok(None),
        MemoryScope::Project => workspace_uuid
            .filter(|value| !value.trim().is_empty())
            .map(Some)
            .ok_or_else(|| "MEMORY_PROJECT_REQUIRED: no active project workspace".to_string()),
    }
}

pub(super) fn validate_text(text: &str) -> Result<String, String> {
    let text = text.trim();
    if text.is_empty() || text.len() > MAX_TEXT_BYTES {
        return Err(format!(
            "MEMORY_TEXT_INVALID: text must contain 1..={MAX_TEXT_BYTES} UTF-8 bytes"
        ));
    }
    Ok(text.to_string())
}

pub(super) fn normalize_tags(tags: &[String]) -> Result<Vec<String>, String> {
    if tags.len() > MAX_TAGS {
        return Err(format!("MEMORY_TAGS_INVALID: at most {MAX_TAGS} tags"));
    }
    let mut normalized = Vec::new();
    for tag in tags {
        let value = tag.trim().to_lowercase();
        if value.is_empty() || value.len() > 64 {
            return Err("MEMORY_TAGS_INVALID: tags must contain 1..=64 bytes".to_string());
        }
        if !normalized.contains(&value) {
            normalized.push(value);
        }
    }
    Ok(normalized)
}

struct NormalizedMemoryQuery {
    terms: Vec<String>,
    fts_term_count: usize,
    strict_fts: String,
    ranked_fts: String,
}

fn normalize_query(query: &str) -> Result<NormalizedMemoryQuery, String> {
    if query.trim().is_empty() || query.len() > MAX_QUERY_BYTES {
        return Err(format!(
            "MEMORY_QUERY_INVALID: query must contain 1..={MAX_QUERY_BYTES} bytes"
        ));
    }
    let mut terms = Vec::new();
    for term in query.split_whitespace().map(str::to_lowercase) {
        if !terms.contains(&term) {
            terms.push(term);
        }
    }
    if terms.len() > MAX_QUERY_TERMS {
        return Err(format!(
            "MEMORY_QUERY_INVALID: query must contain at most {MAX_QUERY_TERMS} terms"
        ));
    }
    let quoted = terms
        .iter()
        .flat_map(|term| {
            term.split(|character: char| !character.is_alphanumeric())
                .filter(|segment| !segment.is_empty())
                .map(|segment| format!("\"{}\"", segment.replace('"', "\"\"")))
        })
        .collect::<Vec<_>>();
    Ok(NormalizedMemoryQuery {
        terms,
        fts_term_count: quoted.len(),
        strict_fts: quoted.join(" AND "),
        ranked_fts: quoted.join(" OR "),
    })
}

pub(super) fn scope_text(scope: MemoryScope) -> &'static str {
    match scope {
        MemoryScope::User => "user",
        MemoryScope::Project => "project",
    }
}

pub(super) fn source_text(source: MemorySource) -> &'static str {
    match source {
        MemorySource::User => "user",
        MemorySource::Agent => "agent",
        MemorySource::Conversation => "conversation",
    }
}

pub(super) fn current_millis() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub(super) fn db_error(error: rusqlite::Error) -> String {
    tracing::error!(error = %error, "memory database operation failed");
    "MEMORY_STORAGE_UNAVAILABLE".to_string()
}

pub(super) fn json_error(error: serde_json::Error) -> String {
    tracing::error!(error = %error, "memory JSON operation failed");
    "MEMORY_DATA_INVALID".to_string()
}
