//! 图形版「设置 › 数据找回」的四个命令（薄入口）：命令名与参数不变，命令体在
//! [`crate::commands::data_recovery`]（与纯终端桥 `data_recovery.*` 共用）。

use crate::commands::data_recovery::{
    self as core, codes, RecoveryMergeOptions, RecoverySession, RecoverySource,
};
use crate::commands::error::{CommandResult, SerializableError};
use crate::host::context::HostContext;
use crate::state::AccountScopeToken;

/// 宿主上下文；未注册（只在启动早期）时按各命令自己的失败码报错。
fn host(code: &'static str) -> CommandResult<&'static HostContext> {
    crate::host::context().map_err(|error| SerializableError::new(code, error))
}

/// 枚举本机属于当前账号、但不是当前容器的 identity scope 目录及其可找回数据量。
#[tauri::command]
#[specta::specta]
pub async fn data_recovery_scan() -> CommandResult<Vec<RecoverySource>> {
    core::list_sources(host(codes::SCAN_FAILED)?).await
}

/// Inspect a source and persist an unapproved, crash-safe recovery plan.
#[tauri::command]
#[specta::specta]
pub async fn data_recovery_session_inspect(
    source_root: String,
    options: RecoveryMergeOptions,
    scope_token: Option<AccountScopeToken>,
) -> CommandResult<RecoverySession> {
    core::inspect(
        host(codes::SESSION_FAILED)?,
        source_root,
        options,
        scope_token,
    )
    .await
}

/// Approve only if source bytes, plan hash and target scope still match inspect.
#[tauri::command]
#[specta::specta]
pub async fn data_recovery_session_approve(
    session_id: String,
    expected_plan_hash: String,
    scope_token: Option<AccountScopeToken>,
) -> CommandResult<RecoverySession> {
    let ctx = host(codes::SESSION_FAILED)?;
    core::approve(ctx, session_id, expected_plan_hash, scope_token).await
}

/// Apply or resume an approved session under the maintenance barrier.
#[tauri::command]
#[specta::specta]
pub async fn data_recovery_session_apply(
    session_id: String,
    expected_plan_hash: String,
    scope_token: Option<AccountScopeToken>,
) -> CommandResult<RecoverySession> {
    let ctx = host(codes::SESSION_FAILED)?;
    core::apply(ctx, session_id, expected_plan_hash, scope_token).await
}
