//! 主从对话命令：`thread_link_set` / `_remove` / `_remove_all` / `_promote` / `_reorder` / `_list`。
//!
//! 薄入口：规则在 [`crate::thread_link::service`]。写命令持账号写锁与对话索引锁（与删除、
//! 改归属项目互斥），提交后广播 `thread_link_changed`。

use rusqlite::Connection;
#[cfg(feature = "gui")]
use tauri::State;

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::scope_guard::account_write_guard;
use crate::state::{AccountScopeToken, AppState};
use crate::thread_link::codes::THREAD_LINK_STORE_FAILED;
use crate::thread_link::service;
use crate::thread_link::turn_context::{self, ThreadLinkTurnContext};
#[cfg(feature = "gui")]
use crate::thread_link::types::ThreadLinkGroup;
use crate::thread_link::types::{Applied, ThreadLinkError};

fn command_err(error: ThreadLinkError) -> SerializableError {
    if error.retryable() {
        SerializableError::retryable(error.code, error.message)
    } else {
        SerializableError::new(error.code, error.message)
    }
}

async fn with_db<T: Send + 'static>(
    state: &AppState,
    run: impl FnOnce(&Connection) -> Result<T, ThreadLinkError> + Send + 'static,
) -> CommandResult<T> {
    let user_root = state.user_root();
    tokio::task::spawn_blocking(move || {
        let conn = crate::storage::db::open_user_db(&user_root).map_err(|error| {
            SerializableError::retryable(THREAD_LINK_STORE_FAILED, error.to_string())
        })?;
        run(&conn).map_err(command_err)
    })
    .await
    .map_err(|error| SerializableError::retryable(THREAD_LINK_STORE_FAILED, error.to_string()))?
}

/// 写命令共用：校验账号作用域、串行化对话写入、执行并广播。
async fn write<T: Send + 'static>(
    state: &AppState,
    scope_token: &AccountScopeToken,
    operation: &'static str,
    run: impl FnOnce(&Connection) -> Result<Applied<T>, ThreadLinkError> + Send + 'static,
) -> CommandResult<T> {
    let _scope_guard = account_write_guard(state, scope_token, operation).await?;
    let _index_guard = state.conversations_index_lock.lock().await;
    let applied = with_db(state, run).await?;
    service::notify_changed(&applied.changed_masters);
    Ok(applied.value)
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// 把 `slave_thread_id` 挂到 `master_thread_id` 下（已挂在别处即改挂），返回主对话的组。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn thread_link_set(
    state: State<'_, AppState>,
    slave_thread_id: String,
    master_thread_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<ThreadLinkGroup> {
    write(&state, &scope_token, "thread_link_set", move |conn| {
        service::set(conn, &slave_thread_id, &master_thread_id, now_ms())
    })
    .await
}

/// 解除一个从对话（本来就不是从对话时无操作）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn thread_link_remove(
    state: State<'_, AppState>,
    slave_thread_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    write(&state, &scope_token, "thread_link_remove", move |conn| {
        service::remove(conn, &slave_thread_id)
    })
    .await
}

/// 解散主对话的整组。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn thread_link_remove_all(
    state: State<'_, AppState>,
    master_thread_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    write(
        &state,
        &scope_token,
        "thread_link_remove_all",
        move |conn| service::remove_all(conn, &master_thread_id),
    )
    .await
}

/// 从对话升为主对话，原主对话排第一个从对话；返回新组。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn thread_link_promote(
    state: State<'_, AppState>,
    slave_thread_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<ThreadLinkGroup> {
    write(&state, &scope_token, "thread_link_promote", move |conn| {
        service::promote(conn, &slave_thread_id, now_ms())
    })
    .await
}

/// 按给定顺序重排从对话；集合与现有不一致返回 `THREAD_LINK_STATE_CONFLICT`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn thread_link_reorder(
    state: State<'_, AppState>,
    master_thread_id: String,
    slave_thread_ids: Vec<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<ThreadLinkGroup> {
    write(&state, &scope_token, "thread_link_reorder", move |conn| {
        service::reorder(conn, &master_thread_id, &slave_thread_ids)
    })
    .await
}

/// `agent_send_message` 用：本对话的主从关系，写进 head 的 `co_conversations` /
/// `lead_conversation`（方案 §6.2）。读不出时返回 `None`，这一轮两个键保持原样，不阻塞发送。
pub(crate) async fn turn_context(
    state: &AppState,
    thread_id: &str,
) -> Option<ThreadLinkTurnContext> {
    let thread_id = thread_id.to_owned();
    let result = with_db(state, move |conn| {
        turn_context::for_thread(conn, &thread_id).map_err(ThreadLinkError::from)
    })
    .await;
    match result {
        Ok(context) => Some(context),
        Err(error) => {
            tracing::warn!(code = %error.code, "thread link turn context skipped");
            None
        }
    }
}

/// 全部主从分组（只含两端都还在的关系）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn thread_link_list(state: State<'_, AppState>) -> CommandResult<Vec<ThreadLinkGroup>> {
    with_db(&state, service::list_groups).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::thread_link::codes;

    #[test]
    fn only_store_failures_are_retryable() {
        let store = command_err(ThreadLinkError::new(THREAD_LINK_STORE_FAILED, "busy"));
        assert!(store.retryable);
        let depth = command_err(ThreadLinkError::new(codes::THREAD_LINK_DEPTH, "deep"));
        assert!(!depth.retryable);
        assert_eq!(depth.code, codes::THREAD_LINK_DEPTH);
    }
}
