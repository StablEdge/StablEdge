//! 任务（issue）的 Tauri command（只在 GUI 宿主编译）。
//!
//! 从 `commands/issue_store.rs` 原样移出；`with_store` / `write` / `announce` 等共用入口仍在上层模块。

use super::{host, write};
use crate::commands::error::CommandResult;
use crate::commands::{issue_todo_core, issue_view_core};
use crate::issues::mandate::Policy;
use crate::issues::model::{
    IssueCreateInput, IssueDetail, IssueInbox, IssuePolicyInfo, IssueRecord, Outcome,
};
use crate::issues::progress::IssueProgress;
use crate::issues::sync_shared::todo::{ensure_writable, WriteKind};
use crate::issues::{delivery, lifecycle, rows, service, store};
use crate::state::{AccountScopeToken, AppState};
use tauri::State;

#[tauri::command]
#[specta::specta]
pub async fn issue_policy_get() -> CommandResult<IssuePolicyInfo> {
    Ok(service::policy_info(&Policy::current()))
}

/// 全部任务（`open_only` 时只列未结束的），按优先级、创建时间排。
#[tauri::command]
#[specta::specta]
pub async fn issue_list(
    state: State<'_, AppState>,
    open_only: bool,
) -> CommandResult<Vec<IssueRecord>> {
    issue_view_core::list(state.inner(), open_only).await
}

/// 收件箱：只含「需要我处理」的任务，计数等于列表长度。
#[tauri::command]
#[specta::specta]
pub async fn issue_inbox(state: State<'_, AppState>) -> CommandResult<IssueInbox> {
    issue_view_core::inbox(state.inner()).await
}

#[tauri::command]
#[specta::specta]
pub async fn issue_get(state: State<'_, AppState>, id: String) -> CommandResult<IssueDetail> {
    issue_view_core::detail(state.inner(), id).await
}

/// 执行进度摘要（只读）：负责对话最新的计划清单；没报计划时只给最近一次动作时间。
#[tauri::command]
#[specta::specta]
pub async fn issue_progress(
    state: State<'_, AppState>,
    issue_id: String,
) -> CommandResult<IssueProgress> {
    issue_view_core::progress(state.inner(), issue_id).await
}

/// 新建并派发。负责人是 Agent 且没选会话时，宿主在选的项目里新开一条对话来执行，
/// 并记住选的模型；没有新开对话却传了模型时拒绝，不静默忽略。
#[tauri::command]
#[specta::specta]
pub async fn issue_create(
    state: State<'_, AppState>,
    input: IssueCreateInput,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueRecord> {
    host::create(&state, input, &scope_token).await
}

/// 本人补充说明或回答提问。
#[tauri::command]
#[specta::specta]
pub async fn issue_reply(
    state: State<'_, AppState>,
    id: String,
    text: String,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueRecord> {
    issue_todo_core::reply(state.inner(), &scope_token, id, text).await
}

/// 本人验收：通过或打回。
#[tauri::command]
#[specta::specta]
pub async fn issue_review(
    state: State<'_, AppState>,
    id: String,
    accept: bool,
    reason: String,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueRecord> {
    host::review(&state, id, accept, reason, &scope_token).await
}

/// 本人批准或驳回被拦下的越档动作。
#[tauri::command]
#[specta::specta]
pub async fn issue_escalation_decide(
    state: State<'_, AppState>,
    id: String,
    approve: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueRecord> {
    issue_todo_core::escalation_decide(state.inner(), &scope_token, id, approve).await
}

/// 停止：结束为 cancelled 并撤回授权，之后不能被消息唤醒。
#[tauri::command]
#[specta::specta]
pub async fn issue_stop(
    state: State<'_, AppState>,
    id: String,
    reason: String,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueRecord> {
    issue_todo_core::stop(state.inner(), &scope_token, id, reason).await
}

/// 结束（不撤回授权，恢复期内可恢复）。
#[tauri::command]
#[specta::specta]
pub async fn issue_close(
    state: State<'_, AppState>,
    id: String,
    outcome: Outcome,
    reason: String,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueRecord> {
    write(&state, &scope_token, "issue_close", move |conn, _| {
        ensure_writable(conn, &id, WriteKind::Execution)?;
        lifecycle::close(conn, &id, outcome, &reason, store::now_ms())
    })
    .await
}

/// 恢复已结束的任务（重校授权；被停止或超过恢复期的要重新派发）。
#[tauri::command]
#[specta::specta]
pub async fn issue_resume(
    state: State<'_, AppState>,
    id: String,
    note: String,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueRecord> {
    write(&state, &scope_token, "issue_resume", move |conn, _| {
        ensure_writable(conn, &id, WriteKind::Execution)?;
        lifecycle::resume(conn, &id, &note, &Policy::current(), store::now_ms())
    })
    .await
}

/// 投递失败的任务：本人点重试，失败的投递从头计次。
#[tauri::command]
#[specta::specta]
pub async fn issue_delivery_retry(
    state: State<'_, AppState>,
    id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueRecord> {
    write(
        &state,
        &scope_token,
        "issue_delivery_retry",
        move |conn, _| {
            ensure_writable(conn, &id, WriteKind::Execution)?;
            let now = store::now_ms();
            delivery::retry_failed(conn, &id, now)?;
            Ok(rows::get(conn, &id, now)?.record)
        },
    )
    .await
}
