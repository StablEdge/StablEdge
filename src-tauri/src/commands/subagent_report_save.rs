//! 报告卡片「存入项目」的命令（薄入口）：拿账号写锁后交给
//! [`crate::commands::subagent_report_core::save`]（与终端桥 `subagent.report.save` 共用）。
//!
//! 设计见《子代理状态与组合方案》5e「报告存入项目」。

use tauri::State;

use crate::commands::error::CommandResult;
use crate::commands::scope_guard::account_write_guard;
use crate::commands::subagent_report_core::{self as core, SavedReport, OP_SAVE};
use crate::state::{AccountScopeToken, AppState};

/// 把本对话 `worker_id` 的报告存到项目根下 `docs/subagent-reports/<标题>.md`，返回写入路径。
#[tauri::command]
#[specta::specta]
pub async fn subagent_report_save_to_project(
    state: State<'_, AppState>,
    thread_id: String,
    worker_id: String,
    title: String,
    scope_token: AccountScopeToken,
) -> CommandResult<SavedReport> {
    let _scope_guard = account_write_guard(&state, &scope_token, OP_SAVE).await?;
    core::save(&state, &thread_id, &worker_id, &title).await
}
