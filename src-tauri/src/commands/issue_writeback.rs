//! 回写来源（Q175-D4）的宿主命令。薄入口：主体在 [`super::issue_writeback_core`]（终端桥共用），业务在
//! [`crate::issues::intake::writeback`]。发送都经回复队列（先落库再发），这里只改队列状态并唤醒轮询。

use super::issue_writeback_core as core;
use crate::commands::error::CommandResult;
use crate::issues::intake::writeback_view::{IssueWritebackAttention, IssueWritebackView};
use crate::state::{AccountScopeToken, AppState};
use tauri::State;

/// 一个任务的回写情况（详情右栏「做完回写到」与确认弹窗）。
#[tauri::command]
#[specta::specta]
pub async fn issue_writeback_get(
    state: State<'_, AppState>,
    issue_id: String,
) -> CommandResult<IssueWritebackView> {
    core::get(state.inner(), issue_id).await
}

/// 回写等本人处理（草稿未发、发送失败）的任务，列表行用。
#[tauri::command]
#[specta::specta]
pub async fn issue_writeback_attention(
    state: State<'_, AppState>,
) -> CommandResult<Vec<IssueWritebackAttention>> {
    core::attention(state.inner()).await
}

/// 本人在详情里点「回复来源」：建（或复用）一条回写草稿。
#[tauri::command]
#[specta::specta]
pub async fn issue_writeback_open(
    state: State<'_, AppState>,
    issue_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueWritebackView> {
    core::open(state.inner(), &scope_token, issue_id).await
}

/// 本人确认发送（可改过正文）：草稿转 pending，立即唤醒轮询发出。
#[tauri::command]
#[specta::specta]
pub async fn issue_writeback_send(
    state: State<'_, AppState>,
    effect_id: String,
    body: String,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueWritebackView> {
    core::send(state.inner(), &scope_token, effect_id, body).await
}

/// 本人点「不回写」：草稿或发送失败的回写转 skipped，动态里记一条。
#[tauri::command]
#[specta::specta]
pub async fn issue_writeback_skip(
    state: State<'_, AppState>,
    effect_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueWritebackView> {
    core::skip(state.inner(), &scope_token, effect_id).await
}

/// 本人对发送失败的回写点「重试」：回到 pending、失败次数清零，立即唤醒轮询。
#[tauri::command]
#[specta::specta]
pub async fn issue_writeback_retry(
    state: State<'_, AppState>,
    effect_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueWritebackView> {
    core::retry(state.inner(), &scope_token, effect_id).await
}
