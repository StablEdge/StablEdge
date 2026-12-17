//! `git_status` 域的内部错误类型。
//!
//! 携带稳定 `code`（见 [`super::codes`]）+ 人类可读 `message` + `retryable`，
//! 由命令层映射为跨进程 [`crate::commands::error::SerializableError`]。域内不
//! 直接依赖命令层错误形状，保持可单测与低耦合。

/// `git_status` 域错误。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitStatusError {
    pub code: &'static str,
    pub message: String,
    pub retryable: bool,
}

impl GitStatusError {
    /// 非可重试错误（路径越权 / 非法、执行异常）。
    pub fn new(code: &'static str, message: String) -> Self {
        Self {
            code,
            message,
            retryable: false,
        }
    }

    /// 可重试错误（超时等瞬时失败）。
    pub fn retryable(code: &'static str, message: String) -> Self {
        Self {
            code,
            message,
            retryable: true,
        }
    }
}

impl std::fmt::Display for GitStatusError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}

impl std::error::Error for GitStatusError {}
