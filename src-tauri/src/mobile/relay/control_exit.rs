//! 控制连接结束后的去向（relay-service.md §4.2.1）：按关闭码与升级时的 HTTP 状态决定
//! 重连、重新注册还是停止。从 `control.rs` 拆出，便于单独看停止条件。
use super::codes::{
    MOBILE_RELAY_BAD_SIGNATURE, MOBILE_RELAY_BANNED, MOBILE_RELAY_REPLACED, MOBILE_RELAY_REVOKED,
    MOBILE_RELAY_URL_INVALID,
};
use super::constants::{
    CLOSE_BANNED, CLOSE_GOING_AWAY, CLOSE_REPLACED, CLOSE_REVOKED, CLOSE_SERVICE_RESTART,
    HTTP_FORBIDDEN, HTTP_GONE, HTTP_UNAUTHORIZED, MAX_BAD_SIGNATURE_STREAK,
};
use super::dial::DialError;

/// 一次控制连接结束后的去向（§4.2.1）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ControlExit {
    /// 普通断线：按退避重连。
    Backoff,
    /// 1001 idle_timeout：退避重置后立即重连。
    Immediate,
    /// 1012 service_restart：随机 0.5～5 s 后重连，退避重置。
    Restart,
    /// 410 rv_gone：先用旧 secret 作废（[`super::revoke::retire`]），再重新注册。
    ReRegister,
    /// 不再重连（4003 / 4009 / 4013 / 403 / 连续 401），附错误码。
    Stop(&'static str),
}

pub fn exit_for_close(code: Option<u16>) -> ControlExit {
    match code {
        Some(CLOSE_REVOKED) => ControlExit::Stop(MOBILE_RELAY_REVOKED),
        Some(CLOSE_REPLACED) => ControlExit::Stop(MOBILE_RELAY_REPLACED),
        // 封禁（总对齐稿 v0.3 §14.3）：不重连、不清凭据（relay_host 只在 REVOKED 时清）。
        Some(CLOSE_BANNED) => ControlExit::Stop(MOBILE_RELAY_BANNED),
        Some(CLOSE_SERVICE_RESTART) => ControlExit::Restart,
        Some(CLOSE_GOING_AWAY) => ControlExit::Immediate,
        _ => ControlExit::Backoff,
    }
}

pub fn exit_for_dial(error: &DialError, bad_signature_streak: u32) -> ControlExit {
    match error {
        DialError::Http {
            status: HTTP_GONE, ..
        } => ControlExit::ReRegister,
        DialError::Http {
            status: HTTP_FORBIDDEN,
            ..
        } => ControlExit::Stop(MOBILE_RELAY_BANNED),
        DialError::Http {
            status: HTTP_UNAUTHORIZED,
            ..
        } if bad_signature_streak >= MAX_BAD_SIGNATURE_STREAK => {
            ControlExit::Stop(MOBILE_RELAY_BAD_SIGNATURE)
        }
        DialError::BadUrl => ControlExit::Stop(MOBILE_RELAY_URL_INVALID),
        _ => ControlExit::Backoff,
    }
}
