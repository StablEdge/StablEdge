//! Storage 失败分类与手机回执映射。分类顺序照抄前端 `classifyStorageError`
//! （`src/api/storageErrors.ts:81-97`），回执映射照抄 `kbFailure`（`bridgeKbErrors.ts`）。
//!
//! 不变量：这里的任何字段、`Display`、`Debug` 都不含 token 或 `Authorization` 值；
//! `message` 只来自前置校验或服务端信封的 `message`。

use super::codes;
use super::constants::{
    HTTP_CONFLICT, HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_PAYLOAD_TOO_LARGE, HTTP_SERVER_ERROR_MIN,
    HTTP_UNAUTHORIZED, HTTP_UNPROCESSABLE, NO_HTTP_STATUS, STORAGE_CODE_ENTERPRISE_UNAUTHORIZED,
    STORAGE_CODE_REAL_NAME_ALT, STORAGE_CODE_REAL_NAME_REQUIRED,
};
use crate::credentials::password_change_required::HOST_ERROR_MESSAGE;
use crate::credentials::LeaseError;
use std::fmt;

/// 失败分类，一类对应 §76 的一个宿主码。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KbErrorKind {
    NotSignedIn,
    Unreachable,
    Forbidden,
    NotFound,
    BadRequest,
    Conflict,
    TooLarge,
    InvalidResponse,
    Internal,
}

/// kb_client 内部的失败。`status` 为 0 表示没有 HTTP 响应。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KbError {
    pub kind: KbErrorKind,
    pub message: Option<String>,
    pub status: u16,
    pub storage_code: Option<i64>,
}

/// 回给手机的失败：`code` 是协议内的小写回执码，`host_code` 是 §76 码，只写日志。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KbAckError {
    pub code: &'static str,
    pub message: Option<String>,
    pub host_code: &'static str,
}

fn hits(status: u16, code: i64, expected: u16) -> bool {
    status == expected || code == i64::from(expected)
}

impl KbError {
    pub fn new(kind: KbErrorKind, message: Option<String>) -> Self {
        Self {
            kind,
            message,
            status: NO_HTTP_STATUS,
            storage_code: None,
        }
    }

    pub fn bad_request(message: impl Into<String>) -> Self {
        Self::new(KbErrorKind::BadRequest, Some(message.into()))
    }

    /// 帧参数不合法：与前端 `fail(ACK.BAD_REQUEST)` 一样不带 message。
    pub fn invalid_frame() -> Self {
        Self::new(KbErrorKind::BadRequest, None)
    }

    pub fn not_signed_in() -> Self {
        Self::new(KbErrorKind::NotSignedIn, None)
    }

    pub fn unreachable() -> Self {
        Self::new(KbErrorKind::Unreachable, None)
    }

    /// 非 2xx 或 `code≠0` 的信封；`code` 与 HTTP 状态任一命中都算（前端 `matches()`）。
    pub fn classify(status: u16, code: i64, message: String) -> Self {
        let kind = if status == HTTP_CONFLICT {
            KbErrorKind::Conflict
        } else if code == STORAGE_CODE_ENTERPRISE_UNAUTHORIZED {
            KbErrorKind::NotSignedIn
        } else if code == STORAGE_CODE_REAL_NAME_REQUIRED || code == STORAGE_CODE_REAL_NAME_ALT {
            KbErrorKind::Forbidden
        } else if hits(status, code, HTTP_UNAUTHORIZED) {
            KbErrorKind::NotSignedIn
        } else if hits(status, code, HTTP_FORBIDDEN) {
            KbErrorKind::Forbidden
        } else if hits(status, code, HTTP_NOT_FOUND) {
            KbErrorKind::NotFound
        } else if hits(status, code, HTTP_CONFLICT) {
            KbErrorKind::Conflict
        } else if hits(status, code, HTTP_PAYLOAD_TOO_LARGE) {
            KbErrorKind::TooLarge
        } else if hits(status, code, HTTP_UNPROCESSABLE) {
            KbErrorKind::BadRequest
        } else if status >= HTTP_SERVER_ERROR_MIN {
            KbErrorKind::Unreachable
        } else {
            KbErrorKind::Internal
        };
        Self {
            kind,
            message: Some(message),
            status,
            storage_code: Some(code),
        }
    }

    /// 租约失败。错误详情可能带服务端原因，不进 message。
    pub fn from_lease(error: &LeaseError) -> Self {
        match error {
            LeaseError::Transient(_) => Self::unreachable(),
            LeaseError::PasswordChangeRequired(_) => {
                Self::new(KbErrorKind::Forbidden, Some(HOST_ERROR_MESSAGE.to_string()))
            }
            LeaseError::NotAuthenticated
            | LeaseError::ContextChanged { .. }
            | LeaseError::SessionInvalid(_) => Self::not_signed_in(),
        }
    }

    pub fn host_code(&self) -> &'static str {
        match self.kind {
            KbErrorKind::NotSignedIn => codes::KB_CLIENT_NOT_SIGNED_IN,
            KbErrorKind::Unreachable => codes::KB_CLIENT_UNREACHABLE,
            KbErrorKind::Forbidden => codes::KB_CLIENT_FORBIDDEN,
            KbErrorKind::NotFound => codes::KB_CLIENT_NOT_FOUND,
            KbErrorKind::BadRequest => codes::KB_CLIENT_BAD_REQUEST,
            KbErrorKind::Conflict => codes::KB_CLIENT_CONFLICT,
            KbErrorKind::TooLarge => codes::KB_CLIENT_TOO_LARGE,
            KbErrorKind::InvalidResponse => codes::KB_CLIENT_INVALID_RESPONSE,
            KbErrorKind::Internal => codes::KB_CLIENT_INTERNAL,
        }
    }

    pub fn to_ack(&self) -> KbAckError {
        let fixed = |text: &str| Some(text.to_string());
        let (code, message) = match self.kind {
            KbErrorKind::NotSignedIn => {
                (codes::ACK_DESKTOP_UNAVAILABLE, fixed(codes::MSG_SIGNED_OUT))
            }
            KbErrorKind::Unreachable => (
                codes::ACK_DESKTOP_UNAVAILABLE,
                fixed(codes::MSG_UNREACHABLE),
            ),
            KbErrorKind::NotFound => (codes::ACK_NOT_FOUND, None),
            KbErrorKind::Forbidden => (codes::ACK_FORBIDDEN, self.message.clone()),
            KbErrorKind::Conflict => (codes::ACK_CONFLICT, self.message.clone()),
            KbErrorKind::TooLarge => (codes::ACK_TOO_LARGE, self.message.clone()),
            KbErrorKind::BadRequest => (codes::ACK_BAD_REQUEST, self.message.clone()),
            KbErrorKind::InvalidResponse | KbErrorKind::Internal => {
                (codes::ACK_INTERNAL, self.message.clone())
            }
        };
        KbAckError {
            code,
            message,
            host_code: self.host_code(),
        }
    }
}

impl fmt::Display for KbError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} (HTTP {})", self.host_code(), self.status)?;
        if let Some(code) = self.storage_code {
            write!(f, ", storage code {code}")?;
        }
        Ok(())
    }
}

impl std::error::Error for KbError {}

impl From<KbError> for KbAckError {
    fn from(error: KbError) -> Self {
        error.to_ack()
    }
}
