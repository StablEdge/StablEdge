//! `/secure/shell/execute` 的错误回执：超时与进程没起来时，在统一错误体上补 `outcome`。
//!
//! 这样 sidecar 不必按宿主的错误类型名 / 消息前缀去猜结束原因：判定只在宿主这一处，
//! 错误类型改名也不会让 sidecar 悄悄失效。其余错误（校验、授权……）不是「命令怎么结束的」，原样返回。

use crate::ipc::constants::shell_outcome::line::OUTCOME_FIELD;
use crate::security::error::SecurityError;
use crate::terminal::outcome::ShellOutcome;
use axum::response::{IntoResponse, Response};

/// spawn 失败时 `SandboxExecution` 消息的前缀（`issue_profile::run_guarded` 写入）。
pub(super) const SPAWN_MESSAGE_PREFIX: &str = "spawn: ";

pub(crate) struct ShellExecError(pub(crate) SecurityError);

impl From<SecurityError> for ShellExecError {
    fn from(error: SecurityError) -> Self {
        Self(error)
    }
}

/// 这个错误对应的结束原因；不是命令结束类的错误返回 None。
pub(super) fn outcome_of(error: &SecurityError) -> Option<ShellOutcome> {
    match error {
        SecurityError::SandboxTimeout(secs) => Some(ShellOutcome::timeout(*secs)),
        // oneshot 超时带回部分输出：同为超时，秒数取 detail.secs；outcome 补在顶层，不碰 error 里的部分输出。
        SecurityError::ShellTimeout(detail) => Some(ShellOutcome::timeout(detail.secs)),
        SecurityError::SandboxExecution(message) if message.starts_with(SPAWN_MESSAGE_PREFIX) => {
            Some(ShellOutcome::spawn_failed())
        }
        _ => None,
    }
}

/// 错误体：统一错误体，命令结束类错误再加顶层 `outcome`。
pub(super) fn body_of(error: &SecurityError) -> serde_json::Value {
    let mut body = error.error_body();
    if let (Some(outcome), Some(map)) = (outcome_of(error), body.as_object_mut()) {
        if let Ok(value) = serde_json::to_value(outcome) {
            map.insert(OUTCOME_FIELD.to_string(), value);
        }
    }
    body
}

impl IntoResponse for ShellExecError {
    fn into_response(self) -> Response {
        let body = body_of(&self.0);
        let status = self.0.into_response().status();
        (status, axum::Json(body)).into_response()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ipc::constants::shell_outcome::{line, reasons};

    #[test]
    fn shell_outcome_timeout_error_body_carries_outcome() {
        let body = body_of(&SecurityError::SandboxTimeout(60));
        assert_eq!(body["error"]["type"], "SandboxTimeout");
        assert_eq!(body[OUTCOME_FIELD][line::REASON], reasons::TIMEOUT);
        assert_eq!(body[OUTCOME_FIELD][line::WAIT_SECS], 60);
        assert!(body[OUTCOME_FIELD][line::CODE].is_null());
    }

    /// oneshot 超时带部分输出：error 里的部分输出字段原样保留，顶层另有 reason=timeout 的 outcome。
    #[test]
    fn shell_outcome_shell_timeout_body_keeps_partial_output_and_outcome() {
        use crate::security::shell_timeout::{
            ShellTimeoutDetail, FIELD_CODE, FIELD_PARTIAL_STDERR, FIELD_PARTIAL_STDOUT,
            FIELD_PARTIAL_TRUNCATED, FIELD_TIMEOUT_SECS, SHELL_TIMEOUT_CODE, SHELL_TIMEOUT_TYPE,
        };
        let error = SecurityError::ShellTimeout(Box::new(ShellTimeoutDetail {
            secs: 7,
            stdout: "built 3/10".into(),
            stderr: "warn".into(),
            truncated: false,
        }));
        let body = body_of(&error);
        assert_eq!(body["success"], false);
        assert_eq!(body["error"]["type"], SHELL_TIMEOUT_TYPE);
        assert_eq!(body["error"][FIELD_CODE], SHELL_TIMEOUT_CODE);
        assert_eq!(body["error"][FIELD_TIMEOUT_SECS], 7);
        assert_eq!(body["error"][FIELD_PARTIAL_STDOUT], "built 3/10");
        assert_eq!(body["error"][FIELD_PARTIAL_STDERR], "warn");
        assert_eq!(body["error"][FIELD_PARTIAL_TRUNCATED], false);
        assert_eq!(body[OUTCOME_FIELD][line::REASON], reasons::TIMEOUT);
        assert_eq!(body[OUTCOME_FIELD][line::WAIT_SECS], 7);
        assert!(body[OUTCOME_FIELD][line::CODE].is_null());
        assert!(body["error"].get(OUTCOME_FIELD).is_none());
        let response = ShellExecError(error).into_response();
        assert_eq!(response.status(), axum::http::StatusCode::GATEWAY_TIMEOUT);
    }

    #[test]
    fn shell_outcome_spawn_error_body_carries_outcome() {
        let error = SecurityError::SandboxExecution(format!("{SPAWN_MESSAGE_PREFIX}not found"));
        let body = body_of(&error);
        assert_eq!(body[OUTCOME_FIELD][line::REASON], reasons::SPAWN_FAILED);
        let wait = SecurityError::SandboxExecution("wait: broken pipe".into());
        assert!(body_of(&wait).get(OUTCOME_FIELD).is_none());
    }

    /// 前缀由 `issue_profile::run_guarded` 写入；那边改了文案这里要跟着改。
    #[test]
    fn shell_outcome_spawn_prefix_matches_the_writer() {
        let source = include_str!("issue_profile.rs");
        let writer = format!("SandboxExecution(format!(\"{SPAWN_MESSAGE_PREFIX}{{}}\"");
        assert!(source.contains(&writer), "spawn prefix drifted");
    }

    #[test]
    fn shell_outcome_other_errors_keep_the_plain_body() {
        let error = SecurityError::Validation("bad".into());
        assert_eq!(body_of(&error), error.error_body());
        let response = ShellExecError(SecurityError::SandboxTimeout(5)).into_response();
        assert_eq!(response.status(), axum::http::StatusCode::GATEWAY_TIMEOUT);
    }
}
