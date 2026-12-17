use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};

use super::shell_timeout::ShellTimeoutDetail;

#[derive(Debug, thiserror::Error)]
pub enum SecurityError {
    #[error("Path traversal blocked: {0}")]
    PathTraversal(String),

    #[error("Path not found: {0}")]
    PathNotFound(String),

    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),

    #[error("Sandbox execution failed: {0}")]
    SandboxExecution(String),

    #[error("Sandbox timeout after {0}s")]
    SandboxTimeout(u64),

    /// oneshot 命令超时被回收，带回部分输出；文案与 `type` 和 [`Self::SandboxTimeout`] 一致。
    #[error("Sandbox timeout after {}s", .0.secs)]
    ShellTimeout(Box<ShellTimeoutDetail>),

    #[error("Key not found for provider: {0}")]
    KeyNotFound(String),

    #[error("Keyring error: {0}")]
    Keyring(String),

    /// 系统钥匙串没有可用的存处（只有 Linux 会报）：没装或没在跑钥匙串服务、没有默认钥匙串，
    /// 或者写进去读不回来。凭据不保存，也不换别的存法。变体名就是错误体里的 `type`，不要改名。
    #[error("System keyring is not available ({}): {}", .0.as_str(), .1)]
    KeyringUnavailable(KeyringUnavailableReason, String),

    /// 系统钥匙串锁着、解锁没完成，或者调用超时（只有 Linux 会报）。同样不保存。
    #[error("System keyring is locked or not responding ({})", .0.as_str())]
    KeyringLocked(KeyringLockedReason),

    #[error("Validation error: {0}")]
    Validation(String),

    #[error("Conflict: {0}")]
    Conflict(String),

    #[error("Unauthorized: {0}")]
    Unauthorized(String),

    /// 宿主忙、这次请求没有执行（如记忆写入队列满），调用方可稍后重试一次；HTTP 503。
    #[error("Service busy: {0}")]
    Busy(String),
}

impl IntoResponse for SecurityError {
    fn into_response(self) -> Response {
        let status = self.status();
        let body = self.error_body();
        (status, axum::Json(body)).into_response()
    }
}

/// 钥匙串为什么没有存处。[`Self::as_str`] 的值会进错误体和命令错误的 `details.key`，前端按它给提示，不要改。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyringUnavailableReason {
    /// 没有会话总线、总线上没有钥匙串服务，或者服务不应答。
    NoService,
    /// 服务在，但还没有默认钥匙串（要先在系统的密码管理工具里建一个）。
    NoDefaultKeyring,
    /// 写入后读不回同样的内容：会话没有真的落盘。
    NotPersisted,
}

impl KeyringUnavailableReason {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::NoService => "no_service",
            Self::NoDefaultKeyring => "no_default_keyring",
            Self::NotPersisted => "not_persisted",
        }
    }
}

/// 钥匙串锁着的几种情形。[`Self::as_str`] 的值同样是稳定契约。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyringLockedReason {
    /// 默认钥匙串锁着；后台路径不弹解锁框，直接报这个。
    Locked,
    /// 用户点了登录、系统弹了解锁框，但没解开（取消、超时或输错后关掉）。
    UnlockNotCompleted,
    /// 钥匙串调用超过时限没回来（多半是在等一个没人理的解锁框）。
    CallTimedOut,
}

impl KeyringLockedReason {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Locked => "locked",
            Self::UnlockNotCompleted => "unlock_not_completed",
            Self::CallTimedOut => "call_timed_out",
        }
    }
}

/// 打开条目失败时，代码托管和任务同步一直用的说法。
const KEYRING_OPEN_FAILED: &str = "打开系统钥匙串失败";

impl SecurityError {
    /// 给自己另有错误码的调用方（代码托管、任务同步）用的一句话：钥匙串没有存处或锁着时说明
    /// 原因，其余情况沿用它们原来的说法。
    pub(crate) fn keyring_open_message(&self) -> String {
        match self {
            SecurityError::KeyringUnavailable(..) | SecurityError::KeyringLocked(_) => {
                self.to_string()
            }
            _ => KEYRING_OPEN_FAILED.to_owned(),
        }
    }

    /// 是不是系统钥匙串本身出的错（存取失败、没有存处、锁着），而不是参数或数据库的错。
    pub(crate) fn is_keyring_access(&self) -> bool {
        matches!(
            self,
            SecurityError::Keyring(_)
                | SecurityError::KeyringUnavailable(..)
                | SecurityError::KeyringLocked(_)
        )
    }

    /// 钥匙串状态错误的稳定原因值；别的错误没有。
    pub(crate) fn keyring_reason(&self) -> Option<&'static str> {
        match self {
            SecurityError::KeyringUnavailable(reason, _) => Some(reason.as_str()),
            SecurityError::KeyringLocked(reason) => Some(reason.as_str()),
            _ => None,
        }
    }

    /// 本错误对应的网关 HTTP 状态；个别路由在统一错误体上补字段时按它回状态。
    pub(crate) fn status(&self) -> StatusCode {
        match self {
            SecurityError::PathTraversal(_) => StatusCode::FORBIDDEN,
            SecurityError::PathNotFound(_) => StatusCode::NOT_FOUND,
            SecurityError::KeyNotFound(_) => StatusCode::NOT_FOUND,
            SecurityError::Validation(_) => StatusCode::BAD_REQUEST,
            SecurityError::Conflict(_) => StatusCode::CONFLICT,
            SecurityError::Unauthorized(_) => StatusCode::UNAUTHORIZED,
            SecurityError::Busy(_) => StatusCode::SERVICE_UNAVAILABLE,
            SecurityError::SandboxTimeout(_) | SecurityError::ShellTimeout(_) => {
                StatusCode::GATEWAY_TIMEOUT
            }
            SecurityError::KeyringUnavailable(..) | SecurityError::KeyringLocked(_) => {
                StatusCode::SERVICE_UNAVAILABLE
            }
            _ => StatusCode::INTERNAL_SERVER_ERROR,
        }
    }

    /// 统一错误体 `{success:false, error}`：ShellTimeout 的 error 由 detail.error_object
    /// 生成（带回部分输出），其他为 `{type, message}`；钥匙串状态错误多一个 `reason`；
    /// 个别路由（shell 执行）在此之上补字段。
    pub(crate) fn error_body(&self) -> serde_json::Value {
        let mut error = match self {
            SecurityError::ShellTimeout(detail) => detail.error_object(self.to_string()),
            _ => serde_json::json!({
                "type": format!("{:?}", self).split('(').next().unwrap_or("Unknown"),
                "message": self.to_string(),
            }),
        };
        if let (Some(reason), Some(object)) = (self.keyring_reason(), error.as_object_mut()) {
            object.insert("reason".to_owned(), serde_json::Value::from(reason));
        }
        serde_json::json!({ "success": false, "error": error })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 前端和别的调用方按 `type` / `reason` 分辨，名字和取值不能跟着重构变。
    #[test]
    fn keyring_state_errors_have_stable_type_reason_and_status() {
        use KeyringLockedReason as Lock;
        use KeyringUnavailableReason as Missing;
        let missing = |reason| SecurityError::KeyringUnavailable(reason, "detail".into());
        let cases = [
            (missing(Missing::NoService), "KeyringUnavailable", "no_service"),
            (missing(Missing::NoDefaultKeyring), "KeyringUnavailable", "no_default_keyring"),
            (missing(Missing::NotPersisted), "KeyringUnavailable", "not_persisted"),
            (SecurityError::KeyringLocked(Lock::Locked), "KeyringLocked", "locked"),
            (
                SecurityError::KeyringLocked(Lock::UnlockNotCompleted),
                "KeyringLocked",
                "unlock_not_completed",
            ),
            (SecurityError::KeyringLocked(Lock::CallTimedOut), "KeyringLocked", "call_timed_out"),
        ];
        for (error, expected_type, expected_reason) in cases {
            assert_eq!(error.status(), StatusCode::SERVICE_UNAVAILABLE);
            let body = error.error_body();
            assert_eq!(body["error"]["type"], expected_type);
            assert_eq!(body["error"]["reason"], expected_reason);
            assert!(error.is_keyring_access());
            assert_eq!(error.keyring_open_message(), error.to_string());
        }
    }

    #[test]
    fn plain_errors_keep_their_old_body_and_wording() {
        let error = SecurityError::Keyring("boom".into());
        assert_eq!(error.status(), StatusCode::INTERNAL_SERVER_ERROR);
        let body = error.error_body();
        assert_eq!(body["error"]["type"], "Keyring");
        assert!(body["error"].get("reason").is_none());
        assert_eq!(error.keyring_open_message(), KEYRING_OPEN_FAILED);
        assert!(error.is_keyring_access());
        assert!(!SecurityError::Validation("x".into()).is_keyring_access());
    }
}
