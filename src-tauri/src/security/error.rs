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

impl SecurityError {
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
            _ => StatusCode::INTERNAL_SERVER_ERROR,
        }
    }

    /// 统一错误体 `{success:false, error}`：ShellTimeout 的 error 由 detail.error_object
    /// 生成（带回部分输出），其他为 `{type, message}`；个别路由（shell 执行）在此之上补字段。
    pub(crate) fn error_body(&self) -> serde_json::Value {
        let error = match self {
            SecurityError::ShellTimeout(detail) => detail.error_object(self.to_string()),
            _ => serde_json::json!({
                "type": format!("{:?}", self).split('(').next().unwrap_or("Unknown"),
                "message": self.to_string(),
            }),
        };
        serde_json::json!({ "success": false, "error": error })
    }
}
