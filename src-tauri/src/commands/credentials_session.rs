//! `credential_session_install` / `credential_session_revoke` 的主体（方案 C 1c）：不带 tauri 类型，
//! 命令只转发到这里，终端桥直接调。从 `credentials.rs` 原样搬出，校验顺序、错误码与文案不变。

use super::codes;
use super::install;
use super::views::{CredentialSessionPayload, CredentialSessionView};
use super::{current_session, reject_unpersisted, repush_model_assignments, revoke_and_abort};
use crate::commands::error::{CommandResult, SerializableError};
use crate::credentials::SessionInit;
use crate::state::AppState;

/// 安装前的参数校验（不碰宿主状态）：`baseUrl` 非空且是登记过的 UB 源站；两个 token 非空、
/// 企业上下文必须带 `companyUserUuid` 在 [`install::checked_session_init`] 里。通过才得到 `SessionInit`。
pub(super) fn validate_install(
    payload: CredentialSessionPayload,
    device_id: String,
) -> CommandResult<SessionInit> {
    if payload.base_url.trim().is_empty() {
        return Err(install::invalid_argument("baseUrl 不能为空"));
    }
    crate::credentials::origin_allowlist::ensure_registered_ub_origin(&payload.base_url)?;
    install::checked_session_init(payload, device_id)
}

/// 把登录 / 切企业得到的完整会话移交宿主（见 `credential_session_install`）。
pub async fn credential_session_install_inner(
    state: &AppState,
    payload: CredentialSessionPayload,
) -> CommandResult<CredentialSessionView> {
    let init = validate_install(payload, state.auth.device_id())?;
    // 钥匙串存不了就在动旧会话之前拒绝（Linux）：被拒时原有会话原样保留。
    install::ensure_storable(state.keyring.clone()).await?;

    // 移交新会话前先撤销旧上下文并取消其在跑的流。顺序不能反：先取消再切换，
    // 长任务的后续轮次才不会带着旧语境跑进新作用域。
    //
    // 这里**不**通知服务端登出：切企业 / 续登录复用的是同一条 session family，
    // 撤销它会把刚拿到的 refresh token 一起作废。
    revoke_and_abort(state, "session replaced", false).await;

    let (_, persisted) = state
        .credential_broker
        .install_session_reporting_persist(init)
        .await;
    if let Err(detail) = persisted {
        if install::DURABLE_SESSION_REQUIRED {
            return Err(reject_unpersisted(state, detail).await);
        }
    }
    repush_model_assignments(state).await;

    current_session(state).await.ok_or_else(|| {
        SerializableError::new(
            codes::SESSION_INVALID_ARGUMENT,
            "会话安装后未能读回".to_string(),
        )
    })
}

/// 撤销当前会话并关插件窗口登录闸门（见 `credential_session_revoke`）。
pub async fn credential_session_revoke_inner(
    state: &AppState,
    reason: Option<String>,
    notify_server: Option<bool>,
) -> CommandResult<()> {
    let reason = reason.unwrap_or_else(|| "logout".to_string());
    revoke_and_abort(state, &reason, notify_server.unwrap_or(true)).await;
    // 宿主会话没了即未登录，关插件窗口登录闸门；不放进 `revoke_and_abort`（装新会话也会先撤旧会话）。
    crate::plugin::window::auth_gate::close(crate::plugin::window::PluginWindowCloseReason::Logout);
    Ok(())
}
