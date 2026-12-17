//! 外部任务执行封顶（Q315 / Q321）的宿主命令：详情页读状态、「允许」「不允许」「跟随默认」。薄入口，
//! 主体在 [`super::issue_exec_cap_core`]（终端桥共用），业务在 [`crate::issues::exec_cap_release`]。只在
//! 本人确认后由前端调用；Agent 没有对应路由。

use super::issue_exec_cap_core as core;
use crate::commands::error::CommandResult;
use crate::issues::exec_cap_release::IssueExecCapState;
use crate::state::{AccountScopeToken, AppState};
use tauri::State;

/// 任务的执行封顶：非外部任务 `external = false`、`cap = None`。本机收到的同事派任务、上级关系快照
/// 没有或已过期时先向 UB 拉一次（最多等几秒，拉不到按 `relation_unknown`）。
#[tauri::command]
#[specta::specta]
pub async fn issue_exec_cap_get(
    state: State<'_, AppState>,
    issue_id: String,
) -> CommandResult<IssueExecCapState> {
    core::get(state.inner(), issue_id).await
}

/// 设为允许：执行封顶到 `local_edit`（记 intake 事件 `exec_cap`）。已经允许的原样返回。
#[tauri::command]
#[specta::specta]
pub async fn issue_exec_cap_release(
    state: State<'_, AppState>,
    issue_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueExecCapState> {
    core::release(state.inner(), &scope_token, issue_id).await
}

/// 设为不允许，封顶回到 `no_exec`（记 intake 事件 `exec_cap_revoked`）。已经不允许的原样返回；
/// 正在跑的命令不中断，`changed` 让封顶缓存失效，下一次放行判定起生效。
#[tauri::command]
#[specta::specta]
pub async fn issue_exec_cap_revoke(
    state: State<'_, AppState>,
    issue_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueExecCapState> {
    core::revoke(state.inner(), &scope_token, issue_id).await
}

/// 清除手动值、跟随默认（记 intake 事件 `exec_cap_cleared`）。本来就没有手动值的原样返回；
/// 正在跑的命令不中断，下一次放行判定起按默认值。
#[tauri::command]
#[specta::specta]
pub async fn issue_exec_cap_clear(
    state: State<'_, AppState>,
    issue_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueExecCapState> {
    core::clear(state.inner(), &scope_token, issue_id).await
}
