//! 待接入的「重新研判」命令（消息互通 F5）。单独成文件，避免与 `issue_intake.rs` 的其他改动冲突；
//! 业务在 [`crate::issues::intake::judge::retry`]。

use super::issue_store::with_store;
use crate::commands::error::CommandResult;
use crate::commands::scope_guard::account_write_guard;
use crate::issues::intake::types::IntakeItem;
use crate::issues::intake::{judge, runtime, store as intake_store};
use crate::issues::store;
use crate::state::{AccountScopeToken, AppState};
use tauri::State;

/// 研判失败后本人点「重新研判」：只对待处理且研判失败的记录生效，改回排队并立即拉一轮；
/// 其余状态返回 `ISSUE_INVALID_INPUT`。
#[tauri::command]
#[specta::specta]
pub async fn issue_intake_judge_retry(
    state: State<'_, AppState>,
    id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<IntakeItem> {
    let _guard = account_write_guard(&state, &scope_token, "issue_intake_judge_retry").await?;
    let item = with_store(state.user_root(), move |conn, _| {
        judge::retry(conn, &id, store::now_ms())?;
        Ok(intake_store::get(conn, &id)?.item)
    })
    .await?;
    runtime::announce(Some(&item.id));
    runtime::poll_now();
    Ok(item)
}
