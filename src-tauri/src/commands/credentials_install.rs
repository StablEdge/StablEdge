//! 接新会话之前的检查，以及会话没落盘时怎么收场（`credential_session_install` 用）。
//!
//! 这里的检查函数拿不到 broker，也拿不到应用状态：命令要装新会话，只能先从这里得到
//! `SessionInit`，所以任何一条检查不过，原有会话都还没被动过。

use std::sync::Arc;

use super::{codes, CredentialSessionPayload};
use crate::commands::error::{CommandResult, SerializableError};
use crate::credentials::SessionInit;
use crate::security::error::{KeyringUnavailableReason, SecurityError};
use crate::security::ApiKeyStore;

const OP: &str = "credential_session_install";
/// 会话没落盘时撤销用的原因（只进日志）。
pub(super) const REVOKE_NOT_PERSISTED: &str = "session not persisted";

/// 会话必须真的存进系统钥匙串才算登录成功。Linux 上钥匙串可能没有存处，存不下来的登录一
/// 重启就悄悄掉回登录页，所以不让登录；Windows、macOS 维持原样（落盘失败只记日志）。
pub(super) const DURABLE_SESSION_REQUIRED: bool = cfg!(target_os = "linux");

pub(super) fn invalid_argument(message: &str) -> SerializableError {
    SerializableError::new(codes::SESSION_INVALID_ARGUMENT, message.to_owned())
}

/// 「被拒时原有会话不动」靠的是这个函数的参数里没有 broker、没有应用状态：它想动也动不了。
/// 不要给它加这两样；确实要加，就得另想办法保住这一条并补上能证明它的用例。
pub(super) fn checked_session_init(
    payload: CredentialSessionPayload,
    device_id: String,
) -> CommandResult<SessionInit> {
    if payload.user_access.trim().is_empty() || payload.refresh_token.trim().is_empty() {
        return Err(invalid_argument("userAccess 与 refreshToken 都不能为空"));
    }
    let company_uuid = payload.company_uuid.unwrap_or_default();
    let company_user_uuid = payload.company_user_uuid.unwrap_or_default();
    // 企业上下文缺 companyUserUuid 时必须当场失败：宿主没有它就无法 switch_company，
    // 企业 token 一过期就再也换不回来——那正是"流到一半 401 且无法自愈"的形态。
    if !company_uuid.is_empty() && company_user_uuid.is_empty() {
        return Err(invalid_argument(
            "企业上下文必须提供 companyUserUuid，否则宿主无法续期企业 token",
        ));
    }
    Ok(SessionInit {
        base_url: payload.base_url,
        backend_url: payload.backend_url,
        agent_backend_url: payload.agent_backend_url,
        device_id,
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
}

/// 系统钥匙串存得了会话吗（只读探测，不弹框）。存不了就拒绝，不改存到别处。
/// 要在撤销旧会话之前调；只有要求会话落盘的平台才问。
pub(super) async fn ensure_storable(keyring: Arc<ApiKeyStore>) -> CommandResult<()> {
    if !DURABLE_SESSION_REQUIRED {
        return Ok(());
    }
    super::session_keyring::run_keyring_job(OP, None, move || keyring.ensure_system_usable()).await
}

/// 会话装上了但没存进钥匙串时报给前端的错误。
pub(super) fn not_persisted_error(detail: String) -> SerializableError {
    let error = SecurityError::KeyringUnavailable(KeyringUnavailableReason::NotPersisted, detail);
    super::session_keyring::session_err(OP, error)
}
