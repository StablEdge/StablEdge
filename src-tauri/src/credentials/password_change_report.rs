//! 业务客户端撞上 UB / DAB 强制改密门禁（403 + 4223，Q-91）时的统一上报。
//!
//! 各客户端（企业 Skill、统一同步、协作分享、云盘、待办同步）不持有 broker，判定也不该
//! 各写一份：拿到非 2xx 响应体后交给 [`rejected`]，命中就把 broker 的「需要改密」标志置真
//! （翻转时 broker 广播 `auth_password_change_required`），调用方再把本次失败报成
//! [`super::password_change_required::HOST_ERROR_CODE`]，不得归为会话失效或无权限。
//!
//! 通常走不到这里：标志为真时 broker 直接拒签 `Effective` 租约。只有宿主还不知道标志
//! （例如 UB 中途打开门禁开关）时才会真的收到 403。

use super::password_change_required::{
    raw_body_requires_password_change, HOST_ERROR_CODE, HOST_ERROR_MESSAGE, HTTP_FORBIDDEN,
};
use super::LeaseError;
use crate::commands::error::SerializableError;

/// 响应是否是强制改密拒绝；是则上报 broker。调用方据返回值改报统一 code。
pub fn rejected(http_status: u16, raw: &str) -> bool {
    let hit = raw_body_requires_password_change(http_status, raw);
    if hit {
        mark();
    }
    hit
}

/// 把 broker 的「需要改密」标志置真（后台执行；没有 AppHandle 时只记日志）。
pub fn mark() {
    let Ok(app) = crate::host::context() else {
        tracing::warn!(
            code = HOST_ERROR_CODE,
            "password change rejection not reported: no app handle"
        );
        return;
    };
    let Some(state) = app.try_state() else {
        return;
    };
    let broker = state.credential_broker.clone();
    crate::runtime::spawn_background(async move {
        broker.mark_password_change_required().await;
    });
}

/// 命中门禁时调用方返回的租约错误（`code()` 即 `CREDENTIAL_PASSWORD_CHANGE_REQUIRED`）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub fn lease_error() -> LeaseError {
    LeaseError::PasswordChangeRequired(HOST_ERROR_MESSAGE.to_string())
}

/// 租约失败是否是改密门禁（broker 本地拒签）。调用方据此保留统一 code，不吞成本域的泛化失败。
pub fn is_lease_rejection(error: &LeaseError) -> bool {
    matches!(error, LeaseError::PasswordChangeRequired(_))
}

/// 宿主命令 / 网关路由报给前端的改密门禁错误（不可重试）。
pub fn command_error() -> SerializableError {
    SerializableError::new(HOST_ERROR_CODE, HOST_ERROR_MESSAGE)
}

/// 已生成的命令错误是否是改密门禁（复用下层结果的调用方据此不改写 code）。
pub fn is_command_rejection(error: &SerializableError) -> bool {
    error.code == HOST_ERROR_CODE
}

/// 租约失败若是改密门禁，给出统一命令错误；其余情况调用方照旧归为本域失败。
pub fn lease_command_error(error: &LeaseError) -> Option<SerializableError> {
    is_lease_rejection(error).then(command_error)
}

/// 调用方已判定失败、只剩报错的响应：是改密门禁则上报并给出统一命令错误。
/// 只在 403 时读取响应体，其余状态直接返回 `None`。
pub async fn command_error_from(response: reqwest::Response) -> Option<SerializableError> {
    let status = response.status().as_u16();
    if status != HTTP_FORBIDDEN {
        return None;
    }
    let raw = response.text().await.unwrap_or_default();
    rejected(status, &raw).then(command_error)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lease_error_carries_the_host_code() {
        let error = lease_error();
        assert_eq!(error.code(), HOST_ERROR_CODE);
        assert!(is_lease_rejection(&error));
        assert!(!is_lease_rejection(&LeaseError::NotAuthenticated));
        let command = lease_command_error(&error).expect("password gate maps to a command error");
        assert_eq!(command.code, HOST_ERROR_CODE);
        assert!(!command.retryable);
        assert!(lease_command_error(&LeaseError::NotAuthenticated).is_none());
    }

    #[test]
    fn rejected_requires_forbidden_and_the_4223_envelope() {
        let ub = r#"{"code":4223,"data":{"error":"PASSWORD_CHANGE_REQUIRED"}}"#;
        let dab = r#"{"detail":{"code":4223,"dab_code":"ENTITLEMENT_UNAVAILABLE"}}"#;
        let plain = r#"{"code":4031,"data":{"error":"FORBIDDEN"}}"#;
        assert!(rejected(403, ub));
        assert!(rejected(403, dab));
        assert!(!rejected(401, ub));
        assert!(!rejected(403, plain));
    }
}
