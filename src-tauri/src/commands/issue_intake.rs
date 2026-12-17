//! 外部任务准入（41-3）的宿主命令。薄入口：账号写锁、阻塞线程池、事件广播；业务在
//! [`crate::issues::intake`]。凭据只读不出：校验只回成功与否和缺的权限。设置与校验的核心在
//! [`super::issue_intake_core`]（终端桥也调它）。

use super::issue_intake_core as core;
use super::issue_intake_decide;
use super::issue_store::with_store;
use crate::commands::error::CommandResult;
use crate::commands::scope_guard::account_write_guard;
use crate::issues::intake::credentials::IntakeConnectionCheck;
use crate::issues::intake::service::{self, IntakeSettingsView};
use crate::issues::intake::settings::IntakeSettings;
use crate::issues::intake::types::{
    IntakeAcceptInput, IntakeItem, IntakeListing, IntakeSource, SideEffectReceipt,
};
use crate::issues::intake::{reply_queue, runtime, store as intake_store};
use crate::issues::store;
use crate::state::{AccountScopeToken, AppState};
use tauri::State;

/// 待接入列表（`pending_only` 时只列待处理的）+ 模式与最近一次轮询。
#[tauri::command]
#[specta::specta]
pub async fn issue_intake_list(
    state: State<'_, AppState>,
    pending_only: bool,
) -> CommandResult<IntakeListing> {
    with_store(state.user_root(), move |conn, _| {
        service::listing(conn, pending_only)
    })
    .await
}

/// 本人点「接入」：建任务并按 41-2 签授权（外部发起人，档位不超过来源上限），主体见
/// `issue_intake_decide::accept`。外部来源选了 Agent 时交给 Agent（Q175-D5）：只有本人确认的路是「本人点接入」。
#[tauri::command]
#[specta::specta]
pub async fn issue_intake_accept(
    state: State<'_, AppState>,
    id: String,
    input: IntakeAcceptInput,
    scope_token: AccountScopeToken,
) -> CommandResult<IntakeItem> {
    issue_intake_decide::accept(&state, id, input, &scope_token).await
}

/// 本人点「拒绝」：记原因，回复来源（持久化队列，先落库再发）。
#[tauri::command]
#[specta::specta]
pub async fn issue_intake_reject(
    state: State<'_, AppState>,
    id: String,
    reason: String,
    scope_token: AccountScopeToken,
) -> CommandResult<IntakeItem> {
    issue_intake_decide::reject(&state, id, reason, &scope_token).await
}

/// 回复来源连续失败后，本人点重试。
#[tauri::command]
#[specta::specta]
pub async fn issue_intake_reply_retry(
    state: State<'_, AppState>,
    effect_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<IntakeItem> {
    let _guard = account_write_guard(&state, &scope_token, "issue_intake_reply_retry").await?;
    let item = with_store(state.user_root(), move |conn, _| {
        let intake_id = reply_queue::retry(conn, &effect_id, store::now_ms())?;
        Ok(intake_store::get(conn, &intake_id)?.item)
    })
    .await?;
    runtime::announce(Some(&item.id));
    runtime::poll_now();
    Ok(item)
}

/// 一条回复的全部回执（只追加，永久保留）。
#[tauri::command]
#[specta::specta]
pub async fn issue_intake_receipts(
    state: State<'_, AppState>,
    effect_id: String,
) -> CommandResult<Vec<SideEffectReceipt>> {
    with_store(state.user_root(), move |conn, _| {
        reply_queue::receipts(conn, &effect_id)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn issue_intake_settings_get(
    state: State<'_, AppState>,
) -> CommandResult<IntakeSettingsView> {
    core::settings_get(&state).await
}

/// 保存准入设置。个人版里团队指派强制关闭；飞书跟随 `FEISHU_TEAM_ONLY`（Q160 11-04 起放开）。
#[tauri::command]
#[specta::specta]
pub async fn issue_intake_settings_save(
    state: State<'_, AppState>,
    settings: IntakeSettings,
    scope_token: AccountScopeToken,
) -> CommandResult<IntakeSettingsView> {
    core::settings_save(&state, &scope_token, settings).await
}

/// 立即拉一轮（补拉也走这里）。
#[tauri::command]
#[specta::specta]
pub async fn issue_intake_poll_now() -> CommandResult<()> {
    core::poll_now();
    Ok(())
}

/// 校验来源连接：只回成功与否和缺的权限。GitHub 通过时把 login 记进设置。
/// 要联网，不持账号写锁；写回 login 时再拿锁。
#[tauri::command]
#[specta::specta]
pub async fn issue_intake_check(
    state: State<'_, AppState>,
    source: IntakeSource,
    scope_token: AccountScopeToken,
) -> CommandResult<IntakeConnectionCheck> {
    core::check(&state, &scope_token, source).await
}
