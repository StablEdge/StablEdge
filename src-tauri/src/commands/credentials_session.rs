//! `credential_session_install` / `credential_session_revoke` 的主体（方案 C 1c）：不带 tauri 类型，
//! 命令只转发到这里，终端桥直接调。从 `credentials.rs` 原样搬出，校验顺序、错误码与文案不变。

use super::codes;
use super::views::{CredentialSessionPayload, CredentialSessionView};
use super::{current_session, repush_model_assignments, revoke_and_abort};
use crate::commands::error::{CommandResult, SerializableError};
use crate::credentials::SessionInit;
use crate::state::AppState;

/// 安装前的参数校验（不碰宿主状态）：`baseUrl` 非空且是登记过的 UB 源站、两个 token 非空、
/// 企业上下文必须带 `companyUserUuid`。返回 `(company_uuid, company_user_uuid)`。
pub(super) fn validate_install(
    payload: &CredentialSessionPayload,
) -> CommandResult<(String, String)> {
    if payload.base_url.trim().is_empty() {
        return Err(SerializableError::new(
            codes::SESSION_INVALID_ARGUMENT,
            "baseUrl 不能为空".to_string(),
        ));
    }
    crate::credentials::origin_allowlist::ensure_registered_ub_origin(&payload.base_url)?;
    if payload.user_access.trim().is_empty() || payload.refresh_token.trim().is_empty() {
        return Err(SerializableError::new(
            codes::SESSION_INVALID_ARGUMENT,
            "userAccess 与 refreshToken 都不能为空".to_string(),
        ));
    }
    let company_uuid = payload.company_uuid.clone().unwrap_or_default();
    let company_user_uuid = payload.company_user_uuid.clone().unwrap_or_default();
    // 企业上下文缺 companyUserUuid 时必须当场失败：宿主没有它就无法 switch_company，
    // 企业 token 一过期就再也换不回来——那正是"流到一半 401 且无法自愈"的形态。
    if !company_uuid.is_empty() && company_user_uuid.is_empty() {
        return Err(SerializableError::new(
            codes::SESSION_INVALID_ARGUMENT,
            "企业上下文必须提供 companyUserUuid，否则宿主无法续期企业 token".to_string(),
        ));
    }
    Ok((company_uuid, company_user_uuid))
}

/// 把登录 / 切企业得到的完整会话移交宿主（见 `credential_session_install`）。
pub async fn credential_session_install_inner(
    state: &AppState,
    payload: CredentialSessionPayload,
) -> CommandResult<CredentialSessionView> {
    let (company_uuid, company_user_uuid) = validate_install(&payload)?;

    // 移交新会话前先撤销旧上下文并取消其在跑的流。顺序不能反：先取消再切换，
    // 长任务的后续轮次才不会带着旧语境跑进新作用域。
    //
    // 这里**不**通知服务端登出：切企业 / 续登录复用的是同一条 session family，
    // 撤销它会把刚拿到的 refresh token 一起作废。
    revoke_and_abort(state, "session replaced", false).await;

    state
        .credential_broker
        .install_session(SessionInit {
            base_url: payload.base_url,
            backend_url: payload.backend_url,
            agent_backend_url: payload.agent_backend_url,
            device_id: state.auth.device_id(),
            user_uuid: payload.user_uuid,
            username: payload.username,
            user_access: payload.user_access,
            refresh_token: payload.refresh_token,
            refresh_expires_at: payload.refresh_expires_at,
            enterprise_access: payload.enterprise_access.unwrap_or_default(),
            company_uuid,
            company_user_uuid,
            must_change_password: payload.must_change_password,
        })
        .await;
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
