//! 收起的条目（0.4.7 P8 H4）：本人拒绝的与宿主作废的近 7 天待接入行（只读）。业务在
//! [`crate::issues::intake::voided`]；`issue_intake_list` 的参数不变。

use super::issue_store::with_store;
use crate::commands::error::CommandResult;
use crate::issues::intake::types::IntakeItem;
use crate::issues::intake::voided;
use crate::issues::store;
use crate::state::AppState;
use tauri::State;

/// 最多 200 条，按决定时间倒序；行形状同 `issue_intake_list`（带 `decisionReason` 与 `ext`）。
#[tauri::command]
#[specta::specta]
pub async fn issue_intake_voided_list(
    state: State<'_, AppState>,
) -> CommandResult<Vec<IntakeItem>> {
    with_store(state.user_root(), move |conn, _| {
        voided::list(conn, store::now_ms())
    })
    .await
}
