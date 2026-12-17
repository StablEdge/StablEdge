//! 专注设定与工作要求版本的宿主命令，数据在每用户的 `focus.db`（见 [`crate::focus::store`]）。

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::scope_guard::account_write_guard;
use crate::focus::store::{self, FocusConfigRecord, FocusPromptVersion};
use crate::state::{AccountScopeToken, AppState};
use rusqlite::Connection;
use std::path::PathBuf;
use tauri::State;

const FOCUS_STORE_FAILED: &str = "FOCUS_STORE_FAILED";
const FOCUS_STORE_INVALID: &str = "FOCUS_STORE_INVALID";

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or(0)
}

/// 在阻塞线程池里打开 `focus.db` 并执行 `f`。`f` 返回的 `Err` 是输入校验失败。
async fn with_store<T, F>(user_root: PathBuf, f: F) -> CommandResult<T>
where
    T: Send + 'static,
    F: FnOnce(&mut Connection) -> Result<T, String> + Send + 'static,
{
    tokio::task::spawn_blocking(move || {
        let mut conn = store::open(&user_root)
            .map_err(|message| SerializableError::retryable(FOCUS_STORE_FAILED, message))?;
        f(&mut conn).map_err(|message| SerializableError::new(FOCUS_STORE_INVALID, message))
    })
    .await
    .map_err(|error| SerializableError::retryable(FOCUS_STORE_FAILED, error.to_string()))?
}

fn db_error(error: rusqlite::Error) -> String {
    format!("读写专注库失败：{error}")
}

/// 所有对话的专注设定，最近改过的在前。
#[tauri::command]
#[specta::specta]
pub async fn focus_config_list(
    state: State<'_, AppState>,
) -> CommandResult<Vec<FocusConfigRecord>> {
    with_store(state.user_root(), |conn| {
        store::list_configs(conn).map_err(db_error)
    })
    .await
}

/// 保存一个对话的画面设定与工作要求草稿。
#[tauri::command]
#[specta::specta]
pub async fn focus_config_put(
    state: State<'_, AppState>,
    thread_key: String,
    config_json: String,
    draft_prompt: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _guard = account_write_guard(&state, &scope_token, "focus_config_put").await?;
    with_store(state.user_root(), move |conn| {
        store::put_config(conn, &thread_key, &config_json, &draft_prompt, now_ms())
    })
    .await
}

/// 草稿对话变成真实对话后，把设定与版本一起改挂过去。
#[tauri::command]
#[specta::specta]
pub async fn focus_config_move(
    state: State<'_, AppState>,
    from_thread_key: String,
    to_thread_key: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _guard = account_write_guard(&state, &scope_token, "focus_config_move").await?;
    with_store(state.user_root(), move |conn| {
        store::move_thread(conn, &from_thread_key, &to_thread_key, now_ms())
    })
    .await
}

/// 开始专注时记一版工作要求；与该对话最近一版相同则返回 `None`。
#[tauri::command]
#[specta::specta]
pub async fn focus_version_record(
    state: State<'_, AppState>,
    thread_key: String,
    prompt: String,
    config_json: String,
    scope_token: AccountScopeToken,
) -> CommandResult<Option<FocusPromptVersion>> {
    let _guard = account_write_guard(&state, &scope_token, "focus_version_record").await?;
    with_store(state.user_root(), move |conn| {
        store::record_version(conn, &thread_key, &prompt, &config_json, now_ms())
    })
    .await
}

/// 所有对话的工作要求版本，新的在前。
#[tauri::command]
#[specta::specta]
pub async fn focus_version_list(
    state: State<'_, AppState>,
) -> CommandResult<Vec<FocusPromptVersion>> {
    with_store(state.user_root(), |conn| {
        store::list_versions(conn).map_err(db_error)
    })
    .await
}

/// 删除一版，返回是否真的删了。
#[tauri::command]
#[specta::specta]
pub async fn focus_version_delete(
    state: State<'_, AppState>,
    id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<bool> {
    let _guard = account_write_guard(&state, &scope_token, "focus_version_delete").await?;
    with_store(state.user_root(), move |conn| {
        store::delete_version(conn, &id).map_err(db_error)
    })
    .await
}
