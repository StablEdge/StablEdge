//! `auth_session_invalidated` 宿主事件：服务端已撤销本机会话（他处改密，内测问题 0077）。
//!
//! 只通知「会话失效 + 原因」，不带 token / 会话 / 账号标识；前端收到后走与 4219/4220
//! 相同的单飞退出流程（本地撤销、不通知服务端）。

use crate::ipc::constants::events::AUTH_SESSION_INVALIDATED;
use serde::Serialize;

/// `auth_session_invalidated` 的 payload。`reason` 取值见
/// [`super::password_changed::REVOKE_REASON_PASSWORD_CHANGED`]。
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub struct AuthSessionInvalidatedPayload {
    pub reason: String,
}

/// 全窗口广播会话失效（best-effort：没有 AppHandle 时只记日志）。
pub fn emit(reason: &str) {
    let Ok(app) = crate::host::context() else {
        tracing::warn!(reason, "auth_session_invalidated skipped: no app handle");
        return;
    };
    let payload = AuthSessionInvalidatedPayload {
        reason: reason.to_string(),
    };
    if let Err(error) = app.emit(AUTH_SESSION_INVALIDATED, payload) {
        tracing::warn!(%error, reason, "emit auth_session_invalidated failed");
    }
}
