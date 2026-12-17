//! sidecar 启动错误（P7-7 PR-G 拆分）。
//!
//! [`SidecarStartError`] 是 `state::sidecar_runtime` / `state::initialize`
//! 的对外错误类型；`should_retry_start` 决定哪些 code 触发宿主侧的
//! sidecar 重启策略。锁值集合由 `start_retry_predicate_*` 单测护栏。

use super::codes;

#[derive(Debug, Clone)]
pub struct SidecarStartError {
    pub code: &'static str,
    pub message: String,
    pub retryable: bool,
}

impl SidecarStartError {
    pub(super) fn new(code: &'static str, message: impl Into<String>, retryable: bool) -> Self {
        Self {
            code,
            message: message.into(),
            retryable,
        }
    }

    pub fn security_port_exhausted(message: impl Into<String>) -> Self {
        Self::new(codes::SECURITY_PORT_EXHAUSTED, message, true)
    }

    pub fn security_server_bind_failed(message: impl Into<String>) -> Self {
        Self::new(codes::SECURITY_SERVER_BIND_FAILED, message, true)
    }

    pub fn should_retry_start(&self) -> bool {
        self.retryable
            && matches!(
                self.code,
                codes::HELLO_TIMEOUT | codes::READY_TIMEOUT | codes::STARTUP_PIPE_CLOSED
            )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn start_error_shape_is_stable() {
        let err = SidecarStartError::new(codes::HELLO_TIMEOUT, "timeout", true);

        assert_eq!(err.code, "SIDECAR_HELLO_TIMEOUT");
        assert_eq!(err.message, "timeout");
        assert!(err.retryable);
    }

    #[test]
    fn start_retry_predicate_is_limited_to_transient_startup_errors() {
        for code in [
            codes::HELLO_TIMEOUT,
            codes::READY_TIMEOUT,
            codes::STARTUP_PIPE_CLOSED,
        ] {
            let err = SidecarStartError::new(code, "transient", true);
            assert!(err.should_retry_start(), "{code} should retry");
        }

        for code in [
            codes::BINARY_NOT_FOUND,
            codes::PYTHON_NOT_FOUND,
            codes::SPAWN_FAILED,
            codes::PROTOCOL_MISMATCH,
        ] {
            let err = SidecarStartError::new(code, "terminal", true);
            assert!(!err.should_retry_start(), "{code} should not retry");
        }

        let non_retryable = SidecarStartError::new(codes::READY_TIMEOUT, "terminal", false);
        assert!(!non_retryable.should_retry_start());
    }

    #[test]
    fn security_error_codes_are_stable() {
        let exhausted = SidecarStartError::security_port_exhausted("ports exhausted");
        assert_eq!(exhausted.code, codes::SECURITY_PORT_EXHAUSTED);
        assert!(exhausted.retryable);

        let bind = SidecarStartError::security_server_bind_failed("bind failed");
        assert_eq!(bind.code, codes::SECURITY_SERVER_BIND_FAILED);
        assert!(bind.retryable);
    }

    #[test]
    fn security_errors_are_not_transient_for_sidecar_retry() {
        for code in [
            codes::SECURITY_PORT_EXHAUSTED,
            codes::SECURITY_SERVER_BIND_FAILED,
        ] {
            let err = SidecarStartError::new(code, "security", true);
            assert!(
                !err.should_retry_start(),
                "{code} is a security error and must NOT trigger sidecar restart"
            );
        }
    }
}
