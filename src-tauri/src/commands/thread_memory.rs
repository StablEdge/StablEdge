//! 对话里的「本对话记忆」面板：用户查看、编辑、删除会话级记忆（memory scope `thread`）。
//!
//! 薄入口：本体在 `memory_core`（终端桥 `thread_memory.*` 同用一份），这里只拿作用域写锁。
//! 只影响这一个对话，与 Agent 的写入同一套校验（上限、修订号）；改完广播
//! `thread_memory_changed`，同一对话开在别的窗口时一起刷新。下一轮的 head 自然带上新值。

use crate::commands::error::{CommandResult, SerializableError};
use crate::host::context::HostContext;
use crate::memory_core;
use crate::recall::thread_memory::ThreadMemoryEntry;
use crate::state::{AccountScopeToken, AppState};
use tauri::State;

fn host() -> CommandResult<&'static HostContext> {
    crate::host::context().map_err(|error| {
        SerializableError::internal(memory_core::MEMORY_STORAGE_UNAVAILABLE, error)
    })
}

/// 列出这个对话的全部会话级记忆（按写入先后）。
#[tauri::command]
#[specta::specta]
pub async fn thread_memory_list(thread_id: String) -> CommandResult<Vec<ThreadMemoryEntry>> {
    memory_core::thread_list(host()?, thread_id).await
}

/// 改一条的正文；修订号不符返回 `MEMORY_REVISION_CONFLICT`（Agent 刚改过），超上限返回额度错误。
#[tauri::command]
#[specta::specta]
pub async fn thread_memory_update(
    state: State<'_, AppState>,
    thread_id: String,
    id: String,
    expected_revision: i64,
    text: String,
    scope_token: AccountScopeToken,
) -> CommandResult<ThreadMemoryEntry> {
    const OP: &str = "thread_memory_update";
    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, OP).await?;
    memory_core::thread_update(host()?, thread_id, id, expected_revision, text).await
}

/// 删一条；修订号不符返回冲突。
#[tauri::command]
#[specta::specta]
pub async fn thread_memory_delete(
    state: State<'_, AppState>,
    thread_id: String,
    id: String,
    expected_revision: i64,
    scope_token: AccountScopeToken,
) -> CommandResult<ThreadMemoryEntry> {
    const OP: &str = "thread_memory_delete";
    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, OP).await?;
    memory_core::thread_delete(host()?, thread_id, id, expected_revision).await
}
