//! Read-only projection helpers. No handle, row, or user content outlives the read.
use rusqlite::Connection;
use serde_json::Value;

use super::thread_paging::{self, UserMessageSummary};

pub(super) const USER_MESSAGE_PREVIEW_CHARS: usize = 300;

pub(super) fn page_sql(cursor: Option<i64>) -> &'static str {
    if cursor.is_some() {
        "SELECT content_json, seq_no FROM segment_row WHERE thread_id = ?1 AND seq_no < ?2
         ORDER BY seq_no DESC, created_at_ms DESC, ord DESC LIMIT ?3"
    } else {
        "SELECT content_json, seq_no FROM segment_row WHERE thread_id = ?1
         ORDER BY seq_no DESC, created_at_ms DESC, ord DESC LIMIT ?2"
    }
}

/// 导航只保留截短的用户预览和紧随其后的模型。每行用完就丢，不拼投影数组再整体解析。
/// SQL 的索引顺序与原 stable sort 在正常行上一致；缺序号的记录须按旧口径（0）重排。
pub(super) fn user_index(
    conn: &Connection,
    thread_id: &str,
) -> rusqlite::Result<Vec<UserMessageSummary>> {
    let started = std::time::Instant::now();
    let snapshot = conn.unchecked_transaction()?;
    let rows_exist = snapshot.query_row(
        "SELECT EXISTS(SELECT 1 FROM segment_row WHERE thread_id = ?1)",
        [thread_id],
        |r| r.get::<_, bool>(0),
    )?;
    let mut messages = Vec::new();
    let mut bytes = 0usize;
    if rows_exist {
        let mut query = snapshot.prepare_cached(thread_paging::USER_PROJECTION)?;
        let mut rows = query.query([thread_id])?;
        let mut awaiting = false;
        let mut previous = None;
        while let Some(row) = rows.next()? {
            let text = row
                .get_ref(0)?
                .as_str()
                .map_err(|_| rusqlite::Error::InvalidQuery)?;
            bytes += text.len();
            let segment: Value = serde_json::from_str(text).map_err(parse_error)?;
            let key = (
                thread_paging::segment_seq(&segment),
                thread_paging::segment_created_at(&segment),
            );
            if previous.is_some_and(|p| p > key) {
                let raw = thread_paging::user_message_source(&snapshot, thread_id)?;
                return thread_paging::user_message_summaries(&raw).map_err(parse_error);
            }
            previous = Some(key);
            thread_paging::push_summary(&mut messages, &mut awaiting, &segment);
        }
    } else if let Some(raw) = crate::storage::db::thread_content::read(&snapshot, thread_id)? {
        bytes = raw.len();
        messages = thread_paging::user_message_summaries(&raw).map_err(parse_error)?;
    }
    snapshot.commit()?;
    tracing::debug!(
        rows = messages.len(),
        bytes,
        elapsed_ms = started.elapsed().as_millis() as u64,
        "thread user index projection"
    );
    Ok(messages)
}

fn parse_error(error: serde_json::Error) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(error))
}

#[cfg(test)]
#[path = "thread_projection_tests.rs"]
mod tests;
