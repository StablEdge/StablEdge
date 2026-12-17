//! 对话未发出消息（outbox，Q-286-3）的薄入口；表与读写在 `storage::db::thread_outbox`。
//!
//! 前端在用户段写入后、派发前 `put`（pending），宿主确认送达即 `delete`，送达确认前失败
//! `mark_failed`；打开对话时 `list` 取回。四条命令都带账号作用域 token：写走
//! `account_write_guard`，读走 `require_current_scope`（换号途中不读另一个账号的库）。

pub mod codes;

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::storage::THREAD_OP_FAILED;
use crate::state::{AccountScopeToken, AppState};
use crate::storage::db::thread_outbox::{self, OutboxPut, OutboxRow, OUTBOX_ENTRY_MAX_BYTES};
use codes::CHAT_OUTBOX_TOO_LARGE;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use tauri::State;

/// 写入时前端给的字段；状态、失败次数与时间戳由宿主管。
#[derive(Debug, Clone, Deserialize, specta::Type)]
pub struct ChatOutboxEntryInput {
    /// 与本次发送的用户段 id 相同。
    pub id: String,
    pub thread_id: String,
    /// 排队消息落盘同形的发送参数（去掉回调与插件绑定）。
    pub options_json: String,
    /// 输入框原文（含 marker），「编辑」时回填。
    pub draft_text: String,
    pub hints_json: Option<String>,
    pub quoted_text: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct ChatOutboxEntry {
    pub id: String,
    pub thread_id: String,
    pub options_json: String,
    pub draft_text: String,
    pub hints_json: Option<String>,
    pub quoted_text: Option<String>,
    /// `pending` | `failed`。
    pub status: String,
    pub last_error_code: Option<String>,
    pub attempts: i64,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

impl From<OutboxRow> for ChatOutboxEntry {
    fn from(row: OutboxRow) -> Self {
        Self {
            id: row.id,
            thread_id: row.thread_id,
            options_json: row.options_json,
            draft_text: row.draft_text,
            hints_json: row.hints_json,
            quoted_text: row.quoted_text,
            status: row.status,
            last_error_code: row.last_error_code,
            attempts: row.attempts,
            created_at_ms: row.created_at_ms,
            updated_at_ms: row.updated_at_ms,
        }
    }
}

impl From<ChatOutboxEntryInput> for OutboxPut {
    fn from(input: ChatOutboxEntryInput) -> Self {
        Self {
            id: input.id,
            thread_id: input.thread_id,
            options_json: input.options_json,
            draft_text: input.draft_text,
            hints_json: input.hints_json,
            quoted_text: input.quoted_text,
        }
    }
}

/// 超过字节上限的条目不落库；前端据此码跳过 outbox，发送照常。
pub(crate) fn validate_entry(entry: &OutboxPut) -> CommandResult<()> {
    let bytes = entry.payload_bytes();
    if bytes > OUTBOX_ENTRY_MAX_BYTES {
        return Err(SerializableError::new(
            CHAT_OUTBOX_TOO_LARGE,
            format!("outbox entry is {bytes} bytes, limit {OUTBOX_ENTRY_MAX_BYTES}"),
        ));
    }
    Ok(())
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

async fn with_db<T: Send + 'static>(
    state: &AppState,
    op: &'static str,
    run: impl FnOnce(&Connection) -> rusqlite::Result<T> + Send + 'static,
) -> CommandResult<T> {
    let user_root = state.account_scope_snapshot().user_root;
    let storage_error = move |error: rusqlite::Error| {
        SerializableError::new(THREAD_OP_FAILED, format!("{op}: {error}"))
    };
    // 每条消息发送都要 put / delete 各一次，借连接池里的连接，不现开库。这几条 SQL 不碰连接级状态。
    tauri::async_runtime::spawn_blocking(move || {
        crate::storage::db::user_db_pool::with_user_db_as(
            &user_root,
            |conn| run(&*conn).map_err(storage_error),
            storage_error,
        )
    })
    .await
    .map_err(|error| SerializableError::new(THREAD_OP_FAILED, format!("{op}: {error}")))?
}

/// 写入（或重发时覆盖）一条 pending。
#[tauri::command]
#[specta::specta]
pub async fn chat_outbox_put(
    state: State<'_, AppState>,
    entry: ChatOutboxEntryInput,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    const OP: &str = "chat_outbox_put";
    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, OP).await?;
    let entry = OutboxPut::from(entry);
    validate_entry(&entry)?;
    let now = now_ms();
    with_db(&state, OP, move |conn| {
        thread_outbox::put(conn, &entry, now)
    })
    .await
}

/// 取一个对话的全部未发出条目，按创建时间升序。
#[tauri::command]
#[specta::specta]
pub async fn chat_outbox_list(
    state: State<'_, AppState>,
    thread_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<Vec<ChatOutboxEntry>> {
    const OP: &str = "chat_outbox_list";
    crate::commands::scope_guard::require_current_scope(&state, Some(&scope_token), OP)?;
    let rows = with_db(&state, OP, move |conn| {
        thread_outbox::list(conn, &thread_id)
    })
    .await?;
    Ok(rows.into_iter().map(ChatOutboxEntry::from).collect())
}

/// 送达确认前失败：记错误码、失败次数加一；条目已不在时什么也不做。
#[tauri::command]
#[specta::specta]
pub async fn chat_outbox_mark_failed(
    state: State<'_, AppState>,
    id: String,
    error_code: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    const OP: &str = "chat_outbox_mark_failed";
    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, OP).await?;
    let now = now_ms();
    with_db(&state, OP, move |conn| {
        thread_outbox::mark_failed(conn, &id, &error_code, now).map(|_| ())
    })
    .await
}

/// 送达确认、用户编辑或删除时移除；幂等。
#[tauri::command]
#[specta::specta]
pub async fn chat_outbox_delete(
    state: State<'_, AppState>,
    id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    const OP: &str = "chat_outbox_delete";
    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, OP).await?;
    with_db(&state, OP, move |conn| {
        thread_outbox::delete(conn, &id).map(|_| ())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(text: &str) -> ChatOutboxEntryInput {
        ChatOutboxEntryInput {
            id: "m1".into(),
            thread_id: "thread-1".into(),
            options_json: "{}".into(),
            draft_text: text.into(),
            hints_json: None,
            quoted_text: Some("q".into()),
        }
    }

    #[test]
    fn accepts_entries_within_the_limit() {
        assert!(validate_entry(&OutboxPut::from(input("hello"))).is_ok());
    }

    #[test]
    fn rejects_oversized_entries_with_dedicated_code() {
        let text = "x".repeat(OUTBOX_ENTRY_MAX_BYTES);
        let error = validate_entry(&OutboxPut::from(input(&text))).unwrap_err();
        assert_eq!(error.code, CHAT_OUTBOX_TOO_LARGE);
    }

    #[test]
    fn input_maps_every_field_to_storage_row() {
        let put = OutboxPut::from(input("body"));
        assert_eq!(put.id, "m1");
        assert_eq!(put.thread_id, "thread-1");
        assert_eq!(put.draft_text, "body");
        assert_eq!(put.quoted_text.as_deref(), Some("q"));
        assert_eq!(put.hints_json, None);
    }
}
