//! 最终产物按 `(created_at, id)` 倒序的 cursor 分页。
//!
//! 可按 thread 过滤；同一读事务里一并返回过滤后的总数与按时间分组的计数，
//! 让「本对话」视图不必从全局分页结果里挑，分组标题的数字也是真实总数。

use super::constants::{
    DEFAULT_RECENT_LIMIT, MAX_ID_CHARS, MAX_RECENT_GROUP_BOUNDARIES, MAX_RECENT_LIMIT,
};
use super::error::AgentOutputError;
use super::repository::{row_from_sql, SELECT_COLUMNS};
use super::service::{validate_required, AgentOutputService};
use super::types::{AgentOutputCursor, AgentOutputRecentPage, AgentOutputRow};
use crate::storage::db::user_schema::open_user_db;
use rusqlite::types::Value;
use rusqlite::{params_from_iter, Connection};

const THREAD_FILTER_SQL: &str = "thread_id = ?";
const CURSOR_FILTER_SQL: &str = "(created_at < ? OR (created_at = ? AND id < ?))";
const TOTAL_COLUMN_SQL: &str = "COUNT(*)";
/// 每个分组下界一列：`created_at` 不早于该下界的条数（空表时 SUM 为 NULL）。
const AT_OR_AFTER_COLUMN_SQL: &str = "COALESCE(SUM(created_at >= ?), 0)";

/// 一次分页查询的条件。`group_boundaries` 超过 [`MAX_RECENT_GROUP_BOUNDARIES`] 个或
/// 不是非递增 → `AGENT_OUTPUT_VALIDATION_FAILED`。
#[derive(Debug, Default, Clone, Copy)]
pub struct AgentOutputRecentQuery<'a> {
    pub cursor: Option<&'a AgentOutputCursor>,
    pub limit: Option<u32>,
    /// `Some` 时只看这个对话；`None` 为全部对话。
    pub thread_id: Option<&'a str>,
    /// 分组下界（`created_at` 秒），按**非递增**排列（可相等，相等时夹在中间的组计数为 0）；
    /// 为空表示不要分组计数。
    pub group_boundaries: &'a [i64],
}

impl AgentOutputService {
    pub fn list_recent(
        &self,
        query: AgentOutputRecentQuery<'_>,
    ) -> Result<AgentOutputRecentPage, AgentOutputError> {
        if let Some(cursor) = query.cursor {
            validate_required("cursor.id", &cursor.id, MAX_ID_CHARS)?;
        }
        if let Some(thread_id) = query.thread_id {
            validate_required("thread_id", thread_id, MAX_ID_CHARS)?;
        }
        validate_group_boundaries(query.group_boundaries)?;
        let conn = open_user_db(&self.user_root)?;
        list_page(&conn, &query).map_err(Into::into)
    }
}

pub(crate) fn validate_group_boundaries(boundaries: &[i64]) -> Result<(), AgentOutputError> {
    if boundaries.len() > MAX_RECENT_GROUP_BOUNDARIES {
        return Err(AgentOutputError::Validation(format!(
            "group_boundaries 超过 {MAX_RECENT_GROUP_BOUNDARIES} 个"
        )));
    }
    if boundaries.windows(2).any(|pair| pair[1] > pair[0]) {
        return Err(AgentOutputError::Validation(
            "group_boundaries 必须按非递增排列".to_string(),
        ));
    }
    Ok(())
}

pub(crate) fn list_page(
    conn: &Connection,
    query: &AgentOutputRecentQuery<'_>,
) -> rusqlite::Result<AgentOutputRecentPage> {
    let limit = query
        .limit
        .unwrap_or(DEFAULT_RECENT_LIMIT)
        .clamp(1, MAX_RECENT_LIMIT);
    // 页与计数必须出自同一快照：并发写入时「近三天 N」不能和列表对不上。
    let transaction = conn.unchecked_transaction()?;
    let (total, group_counts) = count_groups(&transaction, query)?;
    let mut items = select_page(&transaction, query, i64::from(limit) + 1)?;
    transaction.commit()?;
    let has_more = items.len() > limit as usize;
    if has_more {
        items.pop();
    }
    let next_cursor = if has_more {
        items.last().map(|last| AgentOutputCursor {
            created_at: last.created_at,
            id: last.id.clone(),
        })
    } else {
        None
    };
    Ok(AgentOutputRecentPage {
        items,
        next_cursor,
        total,
        group_counts,
    })
}

fn where_sql(clauses: &[&str]) -> String {
    if clauses.is_empty() {
        String::new()
    } else {
        format!(" WHERE {}", clauses.join(" AND "))
    }
}

fn select_page(
    conn: &Connection,
    query: &AgentOutputRecentQuery<'_>,
    fetch_limit: i64,
) -> rusqlite::Result<Vec<AgentOutputRow>> {
    let mut clauses = Vec::new();
    let mut params = Vec::new();
    if let Some(thread_id) = query.thread_id {
        clauses.push(THREAD_FILTER_SQL);
        params.push(Value::Text(thread_id.to_string()));
    }
    if let Some(cursor) = query.cursor {
        clauses.push(CURSOR_FILTER_SQL);
        params.push(Value::Integer(cursor.created_at));
        params.push(Value::Integer(cursor.created_at));
        params.push(Value::Text(cursor.id.clone()));
    }
    params.push(Value::Integer(fetch_limit));
    let mut stmt = conn.prepare(&format!(
        "SELECT {SELECT_COLUMNS} FROM output{} ORDER BY created_at DESC, id DESC LIMIT ?",
        where_sql(&clauses)
    ))?;
    let rows = stmt
        .query_map(params_from_iter(params.iter()), row_from_sql)?
        .collect();
    rows
}

/// 返回 `(总数, 分组计数)`；分组计数与 `group_boundaries` 一一对应再多一组（早于最后一个下界）。
fn count_groups(
    conn: &Connection,
    query: &AgentOutputRecentQuery<'_>,
) -> rusqlite::Result<(u32, Vec<u32>)> {
    let boundaries = query.group_boundaries;
    let mut columns = vec![TOTAL_COLUMN_SQL];
    columns.extend(boundaries.iter().map(|_| AT_OR_AFTER_COLUMN_SQL));
    // 占位符按 SQL 文本顺序绑定：SELECT 列里的下界在前，WHERE 里的 thread 在后。
    let mut params: Vec<Value> = boundaries.iter().copied().map(Value::Integer).collect();
    let mut clauses = Vec::new();
    if let Some(thread_id) = query.thread_id {
        clauses.push(THREAD_FILTER_SQL);
        params.push(Value::Text(thread_id.to_string()));
    }
    let sql = format!(
        "SELECT {} FROM output{}",
        columns.join(", "),
        where_sql(&clauses)
    );
    let (total, at_or_after) = conn.query_row(&sql, params_from_iter(params.iter()), |row| {
        let total: i64 = row.get(0)?;
        let at_or_after = (1..=boundaries.len())
            .map(|index| row.get::<_, i64>(index))
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok((total, at_or_after))
    })?;
    if at_or_after.is_empty() {
        return Ok((saturating_u32(total), Vec::new()));
    }
    let mut counts = Vec::with_capacity(at_or_after.len() + 1);
    let mut previous = 0;
    for cumulative in at_or_after.iter().copied().chain(std::iter::once(total)) {
        counts.push(saturating_u32(cumulative - previous));
        previous = cumulative;
    }
    Ok((saturating_u32(total), counts))
}

fn saturating_u32(value: i64) -> u32 {
    u32::try_from(value.max(0)).unwrap_or(u32::MAX)
}
