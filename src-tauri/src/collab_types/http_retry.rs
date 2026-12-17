//! UB 接口的瞬时错误判定（单一来源）。统一同步（`sync::error`，团队版）与同事转发（`collab::share::error`）
//! 共用；`sync::constants` / `sync::error` 从这里再导出，老路径照旧可用。

/// 被视为瞬时错误的 HTTP 状态（另加全部 5xx）。
pub const STATUS_REQUEST_TIMEOUT: u16 = 408;
pub const STATUS_TOO_EARLY: u16 = 425;
pub const STATUS_TOO_MANY_REQUESTS: u16 = 429;
pub const STATUS_SERVER_ERROR_MIN: u16 = 500;

/// 这个 HTTP 状态值不值得重试。
pub fn status_retryable(status: u16) -> bool {
    status >= STATUS_SERVER_ERROR_MIN
        || status == STATUS_REQUEST_TIMEOUT
        || status == STATUS_TOO_EARLY
        || status == STATUS_TOO_MANY_REQUESTS
}
