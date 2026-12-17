//! 办公室对话换项目（自 `team_workspace.rs` 抽出，图形版命令与终端桥共用）。
//!
//! 普通对话开聊后项目锁定（`thread_set_workspace`，不受这里影响）；办公室开聊后也能换，
//! 换时写同样两处绑定，并在 `team.db` 记一条切换，群聊据此画分界线，负责人与成员据此
//! 知道之前的文件结果不再作依据。有人在工作时不能换。

use super::with_store;
use crate::commands::error::{CommandResult, SerializableError};
use crate::state::AppState;
use crate::storage::db::busy::immediate_with_retry_as;
use crate::storage::db::open_user_db;
use crate::team::codes::*;
use crate::team::conversations::get_conversation;
use crate::team::store;
use crate::team::workspace_changes::{self, TeamWorkspaceChange};
use rusqlite::{params, Connection, OptionalExtension, Transaction};

/// 改 `thread.workspace_uuid` 与 `workspace_thread`（同一事务），不看消息数；返回原来的项目。
///
/// 先读原项目、校验目标项目再写：IMMEDIATE 避免升级写锁时撞 BUSY_SNAPSHOT，锁争用时整体重做。
fn move_thread_workspace(
    conn: &mut Connection,
    thread_id: &str,
    workspace_uuid: Option<&str>,
) -> Result<Option<String>, TeamError> {
    immediate_with_retry_as(
        conn,
        |tx| move_in_tx(tx, thread_id, workspace_uuid),
        TeamError::from,
    )
}

fn move_in_tx(
    tx: &Transaction<'_>,
    thread_id: &str,
    workspace_uuid: Option<&str>,
) -> Result<Option<String>, TeamError> {
    let previous: Option<Option<String>> = tx
        .query_row(
            "SELECT workspace_uuid FROM thread WHERE id = ?1",
            [thread_id],
            |row| row.get(0),
        )
        .optional()?;
    let Some(previous) = previous else {
        return Err(TeamError::new(TEAM_CONVERSATION_NOT_FOUND, "对话不存在"));
    };
    if previous.as_deref() == workspace_uuid {
        return Ok(previous);
    }
    if let Some(ws) = workspace_uuid {
        let exists = tx
            .query_row("SELECT 1 FROM workspace WHERE uuid = ?1", [ws], |_| Ok(()))
            .optional()?
            .is_some();
        if !exists {
            return Err(TeamError::new(TEAM_WORKSPACE_NOT_FOUND, "项目不存在"));
        }
    }
    tx.execute(
        "UPDATE thread SET workspace_uuid = ?2 WHERE id = ?1",
        params![thread_id, workspace_uuid],
    )?;
    tx.execute(
        "DELETE FROM workspace_thread WHERE thread_id = ?1",
        [thread_id],
    )?;
    if let Some(ws) = workspace_uuid {
        tx.execute(
            "INSERT OR IGNORE INTO workspace_thread (workspace_uuid, thread_id) VALUES (?1, ?2)",
            params![ws, thread_id],
        )?;
    }
    Ok(previous)
}

/// 办公室换项目（`None` = 不绑定项目；调用方已持作用域读锁）；没变返回 `None`，变了返回这条切换记录。
pub(crate) async fn set_workspace(
    state: &AppState,
    thread_id: String,
    workspace_uuid: Option<String>,
) -> CommandResult<Option<TeamWorkspaceChange>> {
    let busy = state
        .stream_abort
        .read()
        .await
        .active_streams()
        .iter()
        .any(|stream| stream.thread_id == thread_id);
    if busy {
        return Err(SerializableError::new(
            TEAM_CONVERSATION_BUSY,
            "团队还在工作，停下后再换项目",
        ));
    }
    let id = thread_id.clone();
    with_store(state.user_root(), move |conn| {
        get_conversation(conn, &id)?
            .map(|_| ())
            .ok_or_else(|| TeamError::new(TEAM_CONVERSATION_NOT_FOUND, "这条对话不属于任何团队"))
    })
    .await?;
    let previous = {
        let _index_guard = state.conversations_index_lock.lock().await;
        let mut conn = open_user_db(&state.user_root())
            .map_err(|error| SerializableError::retryable(TEAM_STORE_FAILED, error.to_string()))?;
        let previous = move_thread_workspace(&mut conn, &thread_id, workspace_uuid.as_deref())
            .map_err(|error| SerializableError::new(error.code, error.message))?;
        crate::thread_link::service::refresh_after_workspace_change(&conn, &thread_id);
        previous
    };
    if previous == workspace_uuid {
        return Ok(None);
    }
    let id = thread_id.clone();
    let change = with_store(state.user_root(), move |conn| {
        workspace_changes::record_change(
            conn,
            &id,
            previous.as_deref(),
            workspace_uuid.as_deref(),
            store::now_ms(),
        )
    })
    .await?;
    let resolver = state.fs_guard.read().await.thread_scope_resolver();
    resolver.invalidate(&thread_id);
    let _ = resolver.resolve_async(&thread_id).await;
    Ok(Some(change))
}

/// 这间办公室换项目的记录，按时间先后。
pub(crate) async fn list_changes(
    state: &AppState,
    thread_id: String,
) -> CommandResult<Vec<TeamWorkspaceChange>> {
    with_store(state.user_root(), move |conn| {
        Ok(workspace_changes::list_changes(conn, &thread_id)?)
    })
    .await
}

#[cfg(test)]
#[path = "workspace_tests.rs"]
mod tests;
