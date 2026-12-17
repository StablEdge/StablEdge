//! 本人「开始做 / 停下」（Q322）的宿主命令（薄入口）。业务在 [`crate::issues::self_start`]：
//! 只改 `issue.self_started_at` 这一个事实列，派生状态照旧由 `derive_status` 推导。
//! 不复用 `issue_stop`：那是结束任务并撤回授权，这里只是本人手上的进行中标记。

use super::issue_store::write;
use crate::commands::error::CommandResult;
use crate::issues::model::IssueRecord;
use crate::issues::sync_shared::todo::{ensure_writable, WriteKind};
use crate::issues::{self_start, store};
use crate::state::{AccountScopeToken, AppState};
use tauri::State;

/// 本人开始做：本人负责、没有执行会话的未结束任务记下开始时间，派生为「进行中」。重复点不再记。
#[tauri::command]
#[specta::specta]
pub async fn issue_self_start(
    state: State<'_, AppState>,
    id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueRecord> {
    write(&state, &scope_token, "issue_self_start", move |conn, _| {
        ensure_writable(conn, &id, WriteKind::Execution)?;
        self_start::start(conn, &id, store::now_ms())
    })
    .await
}

/// 本人停下：只清开始时间，回到「空闲」；任务不结束、授权不动。
#[tauri::command]
#[specta::specta]
pub async fn issue_self_stop(
    state: State<'_, AppState>,
    id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueRecord> {
    write(&state, &scope_token, "issue_self_stop", move |conn, _| {
        ensure_writable(conn, &id, WriteKind::Execution)?;
        self_start::stop(conn, &id, store::now_ms())
    })
    .await
}
