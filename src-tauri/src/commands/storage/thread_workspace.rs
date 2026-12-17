//! 空对话改绑项目：`thread_set_workspace`。
//!
//! 对话的项目归属在创建时写入，之后只读——历史消息、缓存前缀、文件作用域都以它为准。
//! 唯一的例外是**还没有任何消息**的空对话：用户在新对话里先选项目再开聊，这时换绑
//! 不会让任何已有内容失去依据。一旦有消息（`msg_count > 0`）即锁定，宿主侧拒绝改绑，
//! 前端的禁用只是体验层。

use rusqlite::{params, Connection, OptionalExtension, Transaction};
#[cfg(feature = "gui")]
use tauri::State;

use crate::commands::error::CommandResult;
use crate::state::{AccountScopeToken, AppState};
use crate::storage::db::busy::immediate_with_retry_as;

use super::types::thread_err;

/// 改绑失败的原因（进错误信息，便于前端日志定位）。
#[derive(Debug, PartialEq, Eq)]
pub(super) enum RebindError {
    NotFound,
    HasMessages,
}

impl std::fmt::Display for RebindError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotFound => f.write_str("thread not found"),
            Self::HasMessages => f.write_str("thread already has messages; project is locked"),
        }
    }
}

/// 把空对话改绑到 `workspace_uuid`（`None` = 全局对话）。同一事务内更新
/// `thread.workspace_uuid` 与 `workspace_thread` 绑定表，两者不会分叉。
///
/// 先读消息数再写：IMMEDIATE 让校验与写入同在写锁内（不会校验完就被别处写入消息），
/// 锁争用时整体重做。
pub(super) fn rebind_empty_thread(
    conn: &mut Connection,
    thread_id: &str,
    workspace_uuid: Option<&str>,
) -> Result<(), String> {
    immediate_with_retry_as(
        conn,
        |tx| rebind_in_tx(tx, thread_id, workspace_uuid),
        |e| e.to_string(),
    )
}

fn rebind_in_tx(
    tx: &Transaction<'_>,
    thread_id: &str,
    workspace_uuid: Option<&str>,
) -> Result<(), String> {
    let msg_count: Option<i64> = tx
        .query_row(
            "SELECT COALESCE(msg_count, 0) FROM thread WHERE id = ?1",
            [thread_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    match msg_count {
        None => return Err(RebindError::NotFound.to_string()),
        Some(count) if count > 0 => return Err(RebindError::HasMessages.to_string()),
        Some(_) => {}
    }
    tx.execute(
        "UPDATE thread SET workspace_uuid = ?2 WHERE id = ?1",
        params![thread_id, workspace_uuid],
    )
    .map_err(|e| e.to_string())?;
    tx.execute(
        "DELETE FROM workspace_thread WHERE thread_id = ?1",
        [thread_id],
    )
    .map_err(|e| e.to_string())?;
    if let Some(ws) = workspace_uuid {
        tx.execute(
            "INSERT OR IGNORE INTO workspace_thread (workspace_uuid, thread_id) VALUES (?1, ?2)",
            params![ws, thread_id],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 空对话改绑项目；已有消息的对话返回错误（项目已锁定）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn thread_set_workspace(
    state: State<'_, AppState>,
    id: String,
    workspace_uuid: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        &state,
        Some(&scope_token),
        "thread_set_workspace",
    )?;
    {
        let _index_guard = state.conversations_index_lock.lock().await;
        let mut conn = crate::storage::db::open_user_db(&state.user_root())
            .map_err(|e| thread_err("thread_set_workspace.open_user_db", e))?;
        rebind_empty_thread(&mut conn, &id, workspace_uuid.as_deref())
            .map_err(|e| thread_err("thread_set_workspace.db", e))?;
        crate::thread_link::service::refresh_after_workspace_change(&conn, &id);
    }
    let resolver = {
        let guard = state.fs_guard.read().await;
        guard.thread_scope_resolver()
    };
    resolver.invalidate(&id);
    let _ = resolver.resolve_async(&id).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::db::open_user_db;
    use tempfile::tempdir;

    fn insert_workspaces(conn: &Connection) {
        for ws in ["ws-a", "ws-b"] {
            conn.execute(
                "INSERT INTO workspace (uuid, path, name, created_at, last_opened_at) \
                 VALUES (?1, ?1, ?1, '1', '1')",
                [ws],
            )
            .unwrap();
        }
    }

    fn insert_thread(conn: &Connection, id: &str, msg_count: i64, ws: Option<&str>) {
        insert_workspaces(conn);
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden, msg_count, workspace_uuid) \
             VALUES (?1, 'T', '{}', '1', 1, 0, ?2, ?3)",
            params![id, msg_count, ws],
        )
        .unwrap();
        if let Some(ws) = ws {
            conn.execute(
                "INSERT INTO workspace_thread (workspace_uuid, thread_id) VALUES (?1, ?2)",
                params![ws, id],
            )
            .unwrap();
        }
    }

    fn binding(conn: &Connection, id: &str) -> (Option<String>, Vec<String>) {
        let column: Option<String> = conn
            .query_row(
                "SELECT workspace_uuid FROM thread WHERE id = ?1",
                [id],
                |r| r.get(0),
            )
            .unwrap();
        let mut stmt = conn
            .prepare("SELECT workspace_uuid FROM workspace_thread WHERE thread_id = ?1")
            .unwrap();
        let rows = stmt
            .query_map([id], |r| r.get::<_, String>(0))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        (column, rows)
    }

    #[test]
    fn empty_thread_moves_between_projects_and_back_to_global() {
        let root = tempdir().unwrap();
        let mut conn = open_user_db(root.path()).unwrap();
        insert_thread(&conn, "t1", 0, Some("ws-a"));

        rebind_empty_thread(&mut conn, "t1", Some("ws-b")).unwrap();
        assert_eq!(
            binding(&conn, "t1"),
            (Some("ws-b".into()), vec!["ws-b".into()])
        );

        rebind_empty_thread(&mut conn, "t1", None).unwrap();
        assert_eq!(binding(&conn, "t1"), (None, vec![]));
    }

    #[test]
    fn thread_with_messages_is_locked() {
        let root = tempdir().unwrap();
        let mut conn = open_user_db(root.path()).unwrap();
        insert_thread(&conn, "t1", 2, Some("ws-a"));

        let err = rebind_empty_thread(&mut conn, "t1", Some("ws-b")).unwrap_err();
        assert_eq!(err, RebindError::HasMessages.to_string());
        assert_eq!(
            binding(&conn, "t1"),
            (Some("ws-a".into()), vec!["ws-a".into()])
        );
    }

    #[test]
    fn unknown_project_is_rejected_without_partial_write() {
        let root = tempdir().unwrap();
        let mut conn = open_user_db(root.path()).unwrap();
        insert_thread(&conn, "t1", 0, Some("ws-a"));

        assert!(rebind_empty_thread(&mut conn, "t1", Some("ws-missing")).is_err());
        assert_eq!(
            binding(&conn, "t1"),
            (Some("ws-a".into()), vec!["ws-a".into()])
        );
    }

    #[test]
    fn missing_thread_is_reported() {
        let root = tempdir().unwrap();
        let mut conn = open_user_db(root.path()).unwrap();
        let err = rebind_empty_thread(&mut conn, "nope", None).unwrap_err();
        assert_eq!(err, RebindError::NotFound.to_string());
    }
}
