//! remote 域内部错误形状。
//!
//! 在 `remote/` 内部流转，命令层经 [`RemoteError::into_serializable`] 映射为
//! IPC 标准错误 [`crate::commands::error::SerializableError`]，`code` 只取
//! [`super::codes`] 常量，满足错误码集中管理（强制性要求 §九 E1）。

use crate::commands::error::SerializableError;

/// remote 域错误：结构化 code + 人读 message + 可重试位。
///
/// `fingerprint` / `key_type` 仅在主机指纹相关错误
/// （`SSH_HOST_KEY_UNKNOWN` / `SSH_HOST_KEY_MISMATCH`）时携带，
/// 供前端展示"首次信任 / 指纹变更"确认对话框。
#[derive(Debug, Clone)]
pub struct RemoteError {
    pub code: &'static str,
    pub message: String,
    pub retryable: bool,
    pub fingerprint: Option<String>,
    pub key_type: Option<String>,
}

impl RemoteError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            retryable: false,
            fingerprint: None,
            key_type: None,
        }
    }

    /// 瞬时错误（连接 / 超时 / 断开），允许上层按具名常量重试。
    pub fn transient(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            retryable: true,
            ..Self::new(code, message)
        }
    }

    pub fn with_host_key(mut self, fingerprint: String, key_type: String) -> Self {
        self.fingerprint = Some(fingerprint);
        self.key_type = Some(key_type);
        self
    }

    pub fn into_serializable(self) -> SerializableError {
        if self.retryable {
            SerializableError::retryable(self.code, self.message)
        } else {
            SerializableError::new(self.code, self.message)
        }
    }
}

impl std::fmt::Display for RemoteError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for RemoteError {}
