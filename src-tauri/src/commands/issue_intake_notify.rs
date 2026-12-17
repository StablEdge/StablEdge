//! 外部任务提醒名单（Q332）的写命令：详情页「提醒此人 / 不再提醒」。单独成文件，避免与
//! `issue_intake.rs` 的其他改动冲突；业务在 [`crate::issues::intake::service::set_notify_watch`]。

use super::issue_store::with_store;
use crate::commands::error::CommandResult;
use crate::commands::scope_guard::account_write_guard;
use crate::issues::intake::types::IntakeItem;
use crate::issues::intake::{runtime, service};
use crate::issues::store;
use crate::state::{AccountScopeToken, AppState};
use tauri::State;

/// 把这条外部单的发起人加进（`watch = true`）或移出提醒名单。只传待接入 id：发起人的数字 id
/// 由宿主从记录里取，前端传不进 id。只改提醒，不改准入白名单、可信度与档位。
#[tauri::command]
#[specta::specta]
pub async fn issue_intake_notify_watch_set(
    state: State<'_, AppState>,
    intake_id: String,
    watch: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<IntakeItem> {
    let _guard = account_write_guard(&state, &scope_token, "issue_intake_notify_watch_set").await?;
    let item = with_store(state.user_root(), move |conn, _| {
        service::set_notify_watch(conn, &intake_id, watch, store::now_ms())
    })
    .await?;
    // 名单是全局的：别的待接入的折叠状态也可能变了，整表重读。
    runtime::announce(None);
    Ok(item)
}
