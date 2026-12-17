//! 对话归档的主体（0.4.7，不挂 gui）：批量归档 / 恢复、彻底删除一条已归档对话、列出已归档对话。
//! 图形版命令 [`super::thread_archive`] 与终端桥 `threads.archive` / `threads.purge` /
//! `threads.archived.list` 共用；错误码、载荷与前置校验在 `commands::archive_core`。
//!
//! 调用方先持 `account_scope_write_lock` 读锁并核过作用域；这里再拿 `conversations_index_lock`，
//! 彻底删除的校验与删除在同一把锁里完成。变化经 `crate::host::emit` 广播 `thread_archive_changed`。

use rusqlite::Connection;

use crate::commands::archive_core::{
    purge_precheck, reject_if_running, ThreadArchiveChangeKind, ThreadArchiveChangedPayload,
    ThreadArchiveResult,
};
use crate::commands::error::CommandResult;
use crate::ipc::constants::thread_events;
use crate::state::AppState;

use super::conversations_support::with_thread_db;
use super::thread_db::{row_to_thread, set_threads_archived, thread_archived_at};
use super::thread_running::running_threads;
use super::types::{thread_err, ThreadInfo};

/// 已归档对话（隐藏线程除外），最近归档的在前。列顺序与 `thread_db::row_to_thread` 的下标一致。
const ARCHIVED_SQL: &str = "SELECT id, title, created_at, updated_at, is_pinned, msg_count, token_count, summary, workspace_uuid, meta_json, usage_segment_id, mode_signature, archived_at \
     FROM thread WHERE is_hidden = 0 AND archived_at IS NOT NULL \
     ORDER BY archived_at DESC, updated_at DESC";

fn broadcast(payload: ThreadArchiveChangedPayload) {
    if let Err(error) = crate::host::emit(thread_events::THREAD_ARCHIVE_CHANGED, payload) {
        tracing::warn!("thread_archive_changed: broadcast failed: {error}");
    }
}

/// 批量归档（`archived = true`）或恢复（`false`）对话。
///
/// 归档时只要有一条正在运行就整批拒绝（`ARCHIVE_THREAD_RUNNING`），不写库；恢复不检查运行状态。
/// 不存在的 id 与隐藏线程跳过；有实际改动时广播一次 `thread_archive_changed`。
pub(crate) async fn set_archived(
    state: &AppState,
    thread_ids: Vec<String>,
    archived: bool,
) -> CommandResult<ThreadArchiveResult> {
    let archived_at = archived.then(|| chrono::Utc::now().timestamp_millis());
    if thread_ids.is_empty() {
        let changed = Vec::new();
        return Ok(ThreadArchiveResult {
            changed,
            archived_at,
        });
    }
    let _index_guard = state.conversations_index_lock.lock().await;
    if archived {
        reject_if_running(running_threads(state, &thread_ids).await)?;
    }
    let changed = with_thread_db(state, "thread_set_archived.join", move |conn| {
        set_threads_archived(conn, &thread_ids, archived_at)
            .map_err(|e| thread_err("thread_set_archived.db", e))
    })
    .await?;
    if !changed.is_empty() {
        let kind = if archived {
            ThreadArchiveChangeKind::Archived
        } else {
            ThreadArchiveChangeKind::Restored
        };
        broadcast(ThreadArchiveChangedPayload {
            thread_ids: changed.clone(),
            kind,
            archived_at,
        });
    }
    Ok(ThreadArchiveResult {
        changed,
        archived_at,
    })
}

/// 彻底删除一条已归档对话。校验顺序：不存在 → `ARCHIVE_TARGET_NOT_FOUND`，未归档 →
/// `THREAD_NOT_ARCHIVED`，正在运行 → `ARCHIVE_THREAD_RUNNING`。删除范围与 `thread_delete` 相同
/// （共用 `thread_delete_core`，终端版的删除通知也在那里发），成功后广播 `kind = purged`。
pub(crate) async fn purge(state: &AppState, id: &str) -> CommandResult<()> {
    let _index_guard = state.conversations_index_lock.lock().await;
    let lookup = id.to_owned();
    let archived_at = with_thread_db(state, "thread_purge.join", move |conn| {
        thread_archived_at(conn, &lookup).map_err(|e| thread_err("thread_purge.get", e))
    })
    .await?;
    let running = match archived_at {
        Some(Some(_)) => !running_threads(state, &[id.to_owned()]).await.is_empty(),
        _ => false,
    };
    purge_precheck(id, archived_at, running)?;
    // 归档区「彻底删除」是用户主动删，连带子代理对话（Q-286-6）。
    super::thread_delete_core::delete_thread_locked(state, id, true).await?;
    broadcast(ThreadArchiveChangedPayload {
        thread_ids: vec![id.to_owned()],
        kind: ThreadArchiveChangeKind::Purged,
        archived_at: None,
    });
    Ok(())
}

fn archived_rows(conn: &Connection, limit: usize) -> rusqlite::Result<Vec<ThreadInfo>> {
    let mut stmt = conn.prepare(ARCHIVED_SQL)?;
    let rows = stmt.query_map([], row_to_thread)?;
    rows.take(limit).collect()
}

/// 已归档对话（同图形版「已归档」列表：不含隐藏线程，最近归档的在前），最多 `limit` 条。
pub(crate) async fn list_archived(
    state: &AppState,
    limit: usize,
) -> CommandResult<Vec<ThreadInfo>> {
    with_thread_db(state, "thread_archived_list.join", move |conn| {
        archived_rows(conn, limit).map_err(|e| thread_err("thread_archived_list.db", e))
    })
    .await
}

#[cfg(test)]
#[path = "thread_archive_core_tests.rs"]
mod tests;
