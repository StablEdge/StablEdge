//! GUI 只读查找。查找按 ord 扫描、窗口按段 id 定位；两者均不参与写入授权。
use rusqlite::{params, Connection, OptionalExtension};
use tauri::State;

use super::conversations_support::with_thread_db;
use super::thread_search_core::SEARCHABLE_SEG_TYPES;
use super::types::thread_err;
use crate::commands::error::CommandResult;
use crate::state::AppState;
use crate::storage::db::thread_content;

#[path = "thread_anchor.rs"]
mod anchor;
use anchor::read_window;
pub use anchor::ThreadAnchorWindow;

const SCAN_ROWS: usize = 1024;
const MAX_BYTES: usize = 512 * 1024;
const BEFORE_FIRST: i64 = -1;
// LIMIT 限制实际扫描行数，不在 SQL WHERE 过滤正文，否则一页可能扫描几十万条工具结果。
const SCAN: &str = "SELECT ord, content_json FROM segment_row
    WHERE thread_id = ?1 AND ord > ?2 ORDER BY ord LIMIT ?3";

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThreadFindPage {
    pub rows_json: String,
    pub next_ord: Option<i64>,
    pub revision: i64,
    pub legacy: bool,
    pub searchable_types: Vec<String>,
}

#[tauri::command]
#[specta::specta]
pub async fn thread_find_page(
    state: State<'_, AppState>,
    thread_id: String,
    after_ord: Option<i64>,
) -> CommandResult<ThreadFindPage> {
    with_thread_db(&state, "thread_find_page.join", move |conn| {
        find_page(conn, &thread_id, after_ord).map_err(|e| thread_err("thread_find_page.db", e))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn thread_anchor_window(
    state: State<'_, AppState>,
    thread_id: String,
    segment_id: String,
) -> CommandResult<ThreadAnchorWindow> {
    with_thread_db(&state, "thread_anchor_window.join", move |conn| {
        read_window(conn, &thread_id, &segment_id)
            .map_err(|e| thread_err("thread_anchor_window.db", e))
    })
    .await
}

fn legacy_storage(db: &Connection, id: &str) -> rusqlite::Result<bool> {
    // 旧消息数组也可能已经逐行存入 segment_row。只看首行格式，不在丢失目标时全表扫。
    let row = db
        .query_row(
            "SELECT CASE WHEN seq_no IS NULL THEN
            json_type(content_json, '$.segType') IS NULL AND
            json_extract(content_json, '$.role') IN ('user', 'assistant') AND
            json_type(content_json, '$.timestamp') IS NOT NULL
         ELSE 0 END FROM segment_row WHERE thread_id = ?1 ORDER BY ord LIMIT 1",
            [id],
            |r| r.get::<_, Option<bool>>(0),
        )
        .optional()?;
    if let Some(legacy) = row {
        return Ok(legacy.unwrap_or(false));
    }
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM segment WHERE thread_id = ?1)",
        [id],
        |r| r.get(0),
    )
}

// 忽略 metadata 和工具负载，避免为每个无关字段构造 Value 树。
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct FindRow<'a> {
    #[serde(borrow)]
    id: Option<std::borrow::Cow<'a, str>>,
    #[serde(default)]
    seq_no: Option<i64>,
    #[serde(default)]
    created_at: Option<i64>,
    seg_type: Option<String>,
    #[serde(borrow, default)]
    content: Option<std::borrow::Cow<'a, str>>,
}

// 少数旧版工具段的 content 是对象或数组。正常记录只解析一次；仅类型不符时
// 再按头部判别。无关载荷可跳过，可见正文损坏则显式失败，不能静默漏报。
fn parse_row(raw: &str) -> rusqlite::Result<FindRow<'_>> {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Header {
        seg_type: Option<String>,
    }
    match serde_json::from_str(raw) {
        Ok(row) => Ok(row),
        Err(error) => {
            if let Ok(Header { seg_type }) = serde_json::from_str(raw) {
                if !seg_type
                    .as_deref()
                    .is_some_and(|kind| SEARCHABLE_SEG_TYPES.contains(&kind))
                {
                    return Ok(FindRow {
                        id: None,
                        seq_no: None,
                        created_at: None,
                        seg_type,
                        content: None,
                    });
                }
            }
            Err(rusqlite::Error::FromSqlConversionFailure(
                1,
                rusqlite::types::Type::Text,
                Box::new(error),
            ))
        }
    }
}

fn find_page(db: &Connection, id: &str, after: Option<i64>) -> rusqlite::Result<ThreadFindPage> {
    let started = std::time::Instant::now();
    let tx = db.unchecked_transaction()?;
    let revision = thread_content::revision(&tx, id)?;
    let mut out = String::from("[");
    let mut last = after.unwrap_or(BEFORE_FIRST);
    let mut legacy = false;
    let mut next_ord = None;
    let mut scanned = 0;
    {
        let mut stmt = tx.prepare_cached(SCAN)?;
        let mut rows = stmt.query(params![id, last, SCAN_ROWS + 1])?;
        while let Some(row) = rows.next()? {
            let ord: i64 = row.get(0)?;
            if ord <= last {
                return Err(rusqlite::Error::InvalidQuery);
            }
            if scanned == SCAN_ROWS {
                next_ord = Some(last);
                break;
            }
            let raw = row
                .get_ref(1)?
                .as_str()
                .map_err(|_| rusqlite::Error::InvalidQuery)?;
            let mut item = parse_row(raw)?;
            let Some(kind) = item.seg_type.as_deref() else {
                legacy = true;
                break;
            };
            if SEARCHABLE_SEG_TYPES.contains(&kind)
                && item.content.as_deref().is_some_and(|s| !s.is_empty())
            {
                if item.id.as_deref().unwrap_or_default().is_empty() {
                    return Err(rusqlite::Error::InvalidQuery);
                }
                // 旧逐段记录缺位置字段时沿用用户导航的排序口径，不能误走旧数组迁移。
                item.seq_no.get_or_insert(0);
                item.created_at.get_or_insert(0);
                let text =
                    serde_json::to_string(&item).map_err(|_| rusqlite::Error::InvalidQuery)?;
                if out.len() > 1 {
                    if out.len() + text.len() + 2 > MAX_BYTES {
                        next_ord = Some(last);
                        break;
                    }
                    out.push(',');
                }
                out.push_str(&text);
            }
            last = ord;
            scanned += 1;
        }
    }
    if after.is_none() && !legacy && scanned == 0 {
        legacy = legacy_storage(&tx, id)?;
    }
    tx.commit()?;
    out.push(']');
    tracing::debug!(
        scanned,
        bytes = out.len(),
        elapsed_ms = started.elapsed().as_millis() as u64,
        "thread find page"
    );
    Ok(ThreadFindPage {
        rows_json: if legacy { "[]".to_owned() } else { out },
        revision,
        next_ord,
        legacy,
        searchable_types: if after.is_none() {
            SEARCHABLE_SEG_TYPES
                .iter()
                .map(|s| (*s).to_owned())
                .collect()
        } else {
            Vec::new()
        },
    })
}

#[cfg(test)]
#[path = "thread_find_tests.rs"]
mod tests;
