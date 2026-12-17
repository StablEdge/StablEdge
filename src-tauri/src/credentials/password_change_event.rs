//! `auth_password_change_required` / `auth_password_change_cleared` 宿主事件（Q-91 首次登录强制改密）。
//!
//! 「需要改密」标志由宿主 broker 持有：开多个窗口或重新加载页面都要读到同一个值，前端
//! 自己记的标志会被绕过。标志翻转时全窗口广播，只带信号来源，不带 token / 会话 / 账号标识。
//!
//! 这与 `auth_session_invalidated` 是两回事：UB 对它返回 403（不是 401），会话仍然有效，
//! 前端不得登出、不得清 keyring，只能把用户挡在改密页。

use crate::ipc::constants::events::{AUTH_PASSWORD_CHANGE_CLEARED, AUTH_PASSWORD_CHANGE_REQUIRED};
use serde::Serialize;

/// `source`：登录 / 恢复会话时 `credential_session_install` 带来的标志。
pub const SOURCE_INSTALL: &str = "install";
/// `source`：UB `op=refresh` 响应里的 `must_change_password`（唯一能把标志清回 false 的信号）。
pub const SOURCE_REFRESH: &str = "refresh";
/// `source`：某个请求被 UB / DAB 以 403 + 4223 拒绝。
pub const SOURCE_REJECTED: &str = "rejected";

/// 两个事件共用的 payload。`source` 说明标志由哪条信号得出（登录安装 / refresh 响应 /
/// 请求被 UB 以 4223 拒绝），取值登记在 `docs/events.md` §2.55，仅供日志与诊断，前端
/// 不应按它分支。
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub struct AuthPasswordChangePayload {
    pub source: String,
}

/// 标志翻转后全窗口广播（best-effort：没有 AppHandle 时只记日志）。只在翻转时调用，
/// 同值重复写入不广播。清除时顺带恢复统一同步（改密期间暂停的 worker 与推送）。
pub fn emit(required: bool, source: &str) {
    let event = if required {
        AUTH_PASSWORD_CHANGE_REQUIRED
    } else {
        AUTH_PASSWORD_CHANGE_CLEARED
    };
    let Ok(host) = crate::host::context() else {
        tracing::warn!(
            event,
            source,
            "password change event skipped: no app handle"
        );
        return;
    };
    let payload = AuthPasswordChangePayload {
        source: source.to_string(),
    };
    if let Err(error) = host.emit(event, payload) {
        tracing::warn!(%error, event, source, "emit password change event failed");
    }
    if !required {
        crate::team_sync::on_password_change_cleared();
    }
}
