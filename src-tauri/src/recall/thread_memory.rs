//! 会话级记忆（scope `thread`）：只属于当前对话的约定，压缩时原样保留、删对话时一起删。
//!
//! 只影响一个对话，写入不走长期记忆的审批回执；条数与总字数上限来自协议常量
//! （`THREAD_MEMORY_MAX_ENTRIES` / `THREAD_MEMORY_MAX_TOTAL_CHARS`），sidecar 与前端同源。

use rusqlite::{Connection, Transaction, TransactionBehavior};
use serde::Serialize;

use super::generated_memory_contract::{THREAD_MEMORY_MAX_ENTRIES, THREAD_MEMORY_MAX_TOTAL_CHARS};
use super::memory_kind::char_count;
use crate::storage::db::thread_memory::{self as store, ThreadMemoryRow};

/// 范围名，写进返回条目，对话里的记忆卡据此显示「本对话记忆」。
pub const THREAD_MEMORY_SCOPE: &str = "thread";
/// 条目编号前缀：sidecar 凭它把 update / forget 分到会话级记忆，免审批也只认这个前缀。
pub const THREAD_MEMORY_ID_PREFIX: &str = "tm-";
const THREAD_MEMORY_ID_HEX_LEN: usize = 12;

pub const THREAD_MEMORY_TEXT_INVALID: &str = "MEMORY_THREAD_TEXT_INVALID";
pub const THREAD_MEMORY_BUDGET_EXCEEDED: &str = "MEMORY_THREAD_BUDGET_EXCEEDED";
pub const THREAD_MEMORY_REVISION_CONFLICT: &str = "MEMORY_REVISION_CONFLICT";
const THREAD_MEMORY_STORAGE_UNAVAILABLE: &str = "MEMORY_STORAGE_UNAVAILABLE";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct ThreadMemoryEntry {
    pub id: String,
    pub scope: &'static str,
    pub text: String,
    pub revision: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

impl From<ThreadMemoryRow> for ThreadMemoryEntry {
    fn from(row: ThreadMemoryRow) -> Self {
        Self {
            id: row.id,
            scope: THREAD_MEMORY_SCOPE,
            text: row.text,
            revision: row.revision,
            created_at: row.created_at_ms,
            updated_at: row.updated_at_ms,
        }
    }
}

/// 改 / 删的结果：没找到不算错（卡片显示「没有找到这条记忆」），修订号不符是冲突。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ThreadMemoryChange<T> {
    Applied(T),
    NotFound,
    Conflict { actual_revision: i64 },
}

/// `thread_memory_changed` 事件：这条对话的会话级记忆有了增删改，面板据此重读。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct ThreadMemoryChangedPayload {
    pub thread_id: String,
}

/// 广播写入：best-effort，面板打开时还会自己重读一次；网关线程借全局句柄，未注册时跳过。
pub fn notify_changed(thread_id: &str) {
    let Ok(app) = crate::host::context() else {
        return;
    };
    let payload = ThreadMemoryChangedPayload {
        thread_id: thread_id.to_owned(),
    };
    if let Err(error) = app.emit(
        crate::ipc::constants::events::THREAD_MEMORY_CHANGED,
        payload,
    ) {
        tracing::warn!(%error, thread_id, "emit thread_memory_changed failed");
    }
}

fn db_error(error: rusqlite::Error) -> String {
    tracing::error!(error = %error, "thread memory database operation failed");
    THREAD_MEMORY_STORAGE_UNAVAILABLE.to_string()
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn new_id() -> String {
    let hex = uuid::Uuid::new_v4().simple().to_string();
    format!(
        "{THREAD_MEMORY_ID_PREFIX}{}",
        &hex[..THREAD_MEMORY_ID_HEX_LEN]
    )
}

fn clean_text(text: &str) -> Result<String, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err(format!(
            "{THREAD_MEMORY_TEXT_INVALID}: thread memory text must not be empty"
        ));
    }
    Ok(text.to_string())
}

/// 写入后的条数与总字数不能超上限；详情给出用量，模型据此先整理再写。
fn check_budget(entries: usize, chars: usize) -> Result<(), String> {
    if entries > THREAD_MEMORY_MAX_ENTRIES || chars > THREAD_MEMORY_MAX_TOTAL_CHARS {
        return Err(format!(
            "{THREAD_MEMORY_BUDGET_EXCEEDED}: entries {entries}/{THREAD_MEMORY_MAX_ENTRIES}, \
             chars {chars}/{THREAD_MEMORY_MAX_TOTAL_CHARS}"
        ));
    }
    Ok(())
}

fn immediate(conn: &mut Connection) -> Result<Transaction<'_>, String> {
    Transaction::new(conn, TransactionBehavior::Immediate).map_err(db_error)
}

pub fn list(conn: &Connection, thread_id: &str) -> Result<Vec<ThreadMemoryEntry>, String> {
    let rows = store::list(conn, thread_id).map_err(db_error)?;
    Ok(rows.into_iter().map(ThreadMemoryEntry::from).collect())
}

pub fn append(
    conn: &mut Connection,
    thread_id: &str,
    text: &str,
) -> Result<ThreadMemoryEntry, String> {
    let text = clean_text(text)?;
    let tx = immediate(conn)?;
    let existing = store::list(&tx, thread_id).map_err(db_error)?;
    let chars = existing
        .iter()
        .map(|row| char_count(&row.text))
        .sum::<usize>()
        + char_count(&text);
    check_budget(existing.len() + 1, chars)?;
    let now = now_ms();
    let row = ThreadMemoryRow {
        id: new_id(),
        thread_id: thread_id.to_string(),
        text,
        revision: 1,
        created_at_ms: now,
        updated_at_ms: now,
    };
    store::insert(&tx, &row).map_err(db_error)?;
    tx.commit().map_err(db_error)?;
    Ok(row.into())
}

pub fn update(
    conn: &mut Connection,
    thread_id: &str,
    id: &str,
    expected_revision: i64,
    text: &str,
) -> Result<ThreadMemoryChange<ThreadMemoryEntry>, String> {
    let text = clean_text(text)?;
    let tx = immediate(conn)?;
    let existing = store::list(&tx, thread_id).map_err(db_error)?;
    let Some(current) = existing.iter().find(|row| row.id == id) else {
        return Ok(ThreadMemoryChange::NotFound);
    };
    if current.revision != expected_revision {
        return Ok(ThreadMemoryChange::Conflict {
            actual_revision: current.revision,
        });
    }
    let others = existing
        .iter()
        .filter(|row| row.id != id)
        .map(|row| char_count(&row.text))
        .sum::<usize>();
    check_budget(existing.len(), others + char_count(&text))?;
    let now = now_ms();
    if !store::update_text(&tx, thread_id, id, expected_revision, &text, now).map_err(db_error)? {
        return Ok(ThreadMemoryChange::NotFound);
    }
    let entry = ThreadMemoryEntry {
        id: id.to_string(),
        scope: THREAD_MEMORY_SCOPE,
        text,
        revision: expected_revision + 1,
        created_at: current.created_at_ms,
        updated_at: now,
    };
    tx.commit().map_err(db_error)?;
    Ok(ThreadMemoryChange::Applied(entry))
}

pub fn forget(
    conn: &mut Connection,
    thread_id: &str,
    id: &str,
    expected_revision: i64,
) -> Result<ThreadMemoryChange<ThreadMemoryEntry>, String> {
    let tx = immediate(conn)?;
    let existing = store::list(&tx, thread_id).map_err(db_error)?;
    let Some(current) = existing.into_iter().find(|row| row.id == id) else {
        return Ok(ThreadMemoryChange::NotFound);
    };
    if current.revision != expected_revision {
        return Ok(ThreadMemoryChange::Conflict {
            actual_revision: current.revision,
        });
    }
    if !store::delete(&tx, thread_id, id, expected_revision).map_err(db_error)? {
        return Ok(ThreadMemoryChange::NotFound);
    }
    tx.commit().map_err(db_error)?;
    Ok(ThreadMemoryChange::Applied(current.into()))
}

#[cfg(test)]
#[path = "thread_memory_tests.rs"]
mod tests;
