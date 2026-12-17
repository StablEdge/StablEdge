//! 外部操作审计上传（0.4.7 P11，§A6 / §A6.1）的只读 Tauri 命令：本机还没传到 UB 的审计行与上下文包数。
//! 「重置应用」确认框写明「有 N 条审计记录尚未上传」，P8 的「去实名」横幅看 `blocked_real_name`。
//! 只读、不动队列；本期不发事件（界面打开确认框 / 进设置页时现查）。主体在 [`super::issue_view_core`]
//! （终端桥共用）；返回类型从那里原名转出，前端绑定不变。

use crate::commands::error::CommandResult;
pub use crate::commands::issue_view_core::IssueExtAuditPendingCount;
use crate::state::AppState;
use tauri::State;

/// 本机待上传的审计行与上下文包数（只读）。
#[tauri::command]
#[specta::specta]
pub async fn issue_ext_audit_pending_count(
    state: State<'_, AppState>,
) -> CommandResult<IssueExtAuditPendingCount> {
    super::issue_view_core::ext_audit_pending(state.inner()).await
}
