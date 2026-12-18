//! 完整水合专用，和展示页分开：seq_no 可以重复或为空，不能当续读游标。
//! 主键按 ord 严格递增；同一 revision 内不重排，显示顺序由窗口收齐后稳定排序。

use rusqlite::{params, Connection, OptionalExtension};
use tauri::State;

use super::conversations_support::with_thread_db;
use super::types::thread_err;
use crate::commands::error::CommandResult;
use crate::state::AppState;
use crate::storage::db::thread_content;

mod constants {
    pub(super) const MAX_ROWS: usize = 512;
    pub(super) const MAX_BYTES: usize = 1024 * 1024;
    // 多取一行判断是否还有下一批，整批恰好装满时不额外发空请求。
    pub(super) const QUERY_ROWS: usize = MAX_ROWS + 1;
}
use constants::{MAX_BYTES, MAX_ROWS, QUERY_ROWS};

const BEFORE_FIRST: i64 = -1;
const READ_ROWS: &str = "SELECT ord, content_json FROM segment_row
    WHERE thread_id = ?1 AND ord > ?2 ORDER BY ord LIMIT ?3";
// 只有旧库的单行数组才走 json_each。用原数组下标作游标，不把整个数组送到窗口。
const READ_LEGACY: &str = "SELECT j.key, CASE WHEN j.type = 'object' THEN j.value END
    FROM json_each((SELECT content_json FROM segment WHERE thread_id = ?1
        ORDER BY created_at DESC LIMIT 1)) j WHERE j.key > ?2 LIMIT ?3";

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThreadMessagesLoadChunkResponse {
    pub segments_json: String,
    pub next_ord: Option<i64>,
    pub revision: i64,
    pub total_count: Option<usize>,
}

/// 只读同一快照的正文和版本；续读时窗口必须比对首块版本，不能跨版本拼接。
#[tauri::command]
#[specta::specta]
pub async fn thread_messages_load_chunk(
    state: State<'_, AppState>,
    thread_id: String,
    after_ord: Option<i64>,
) -> CommandResult<ThreadMessagesLoadChunkResponse> {
    with_thread_db(&state, "thread_messages_load_chunk.join", move |conn| {
        read_chunk(conn, &thread_id, after_ord)
            .map_err(|e| thread_err("thread_messages_load_chunk.db", e))
    })
    .await
}

fn read_chunk(
    conn: &Connection,
    thread_id: &str,
    after_ord: Option<i64>,
) -> rusqlite::Result<ThreadMessagesLoadChunkResponse> {
    // 不跨 IPC 持有事务、写锁或连接。revision 与数据不能分别落在两次写入的两侧。
    let snapshot = conn.unchecked_transaction()?;
    let revision = thread_content::revision(&snapshot, thread_id)?;
    let total = if after_ord.is_none() {
        Some(snapshot.query_row(
            "SELECT COUNT(*) FROM segment_row WHERE thread_id = ?1",
            [thread_id],
            |row| row.get::<_, usize>(0),
        )?)
    } else {
        None
    };
    let legacy = match total {
        Some(n) => n == 0,
        None => !snapshot.query_row(
            "SELECT EXISTS(SELECT 1 FROM segment_row WHERE thread_id = ?1)",
            [thread_id],
            |row| row.get::<_, bool>(0),
        )?,
    };
    let total_count = if total == Some(0) {
        let count = snapshot
            .query_row(
                "SELECT CASE WHEN json_type(content_json) = 'array'
                     THEN json_array_length(content_json) END
                 FROM segment WHERE thread_id = ?1 ORDER BY created_at DESC LIMIT 1",
                [thread_id],
                |row| row.get::<_, usize>(0),
            )
            .optional()?;
        Some(count.unwrap_or(0))
    } else {
        total
    };
    let (segments_json, next_ord) = if total_count == Some(0) {
        (String::from("[]"), None)
    } else {
        let sql = if legacy { READ_LEGACY } else { READ_ROWS };
        collect_chunk(&snapshot, sql, thread_id, after_ord.unwrap_or(BEFORE_FIRST))?
    };
    snapshot.commit()?;
    Ok(ThreadMessagesLoadChunkResponse {
        segments_json,
        next_ord,
        revision,
        total_count,
    })
}

fn collect_chunk(
    conn: &Connection,
    sql: &str,
    thread_id: &str,
    after: i64,
) -> rusqlite::Result<(String, Option<i64>)> {
    let mut query = conn.prepare_cached(sql)?;
    let mut rows = query.query(params![thread_id, after, QUERY_ROWS])?;
    let mut out = String::from("[");
    let mut last = after;
    let mut count = 0;
    let mut next = None;
    while let Some(row) = rows.next()? {
        let ord: i64 = row.get(0)?;
        if ord <= last {
            return Err(rusqlite::Error::InvalidQuery);
        }
        let content = row
            .get_ref(1)?
            .as_str()
            .map_err(|_| rusqlite::Error::InvalidQuery)?;
        // 逗号和右括号也占预算。单行超限单独送，不能让游标永远停在它前面。
        if count == MAX_ROWS || (count > 0 && out.len() + content.len() + 2 > MAX_BYTES) {
            next = Some(last);
            break;
        }
        if count > 0 {
            out.push(',');
        }
        out.push_str(content);
        last = ord;
        count += 1;
    }
    out.push(']');
    Ok((out, next))
}

#[cfg(test)]
#[path = "thread_chunks_tests.rs"]
mod tests;
