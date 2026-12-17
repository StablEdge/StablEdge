//! 本地额度账本（[`super::quota`]）的错误码：账本函数以 `"<CODE>: <说明>"` 文本返回，命令层取
//! 冒号前的码作为 `SerializableError.code`。
//!
//! 与前端 `src/platform/quotaErrorCodes.ts` 的同名常量一一对齐，登记见 `docs/error-codes.md`。

/// 登记本轮账本记录时，退避重试用尽仍拿不到 `user.db` 写锁（别的写入长时间占锁）。账本没有写入、
/// 本轮没有发出；按 request_id 幂等，整体重发是安全的，所以 `retryable = true`，前端自动重发一次。
pub const QUOTA_LEDGER_BUSY: &str = "QUOTA_LEDGER_BUSY";

/// 账本的其他失败（开库、SQL、线程池），错误文本没有码前缀时的兜底码；`retryable = false`。
pub const QUOTA_LEDGER_ERROR: &str = "QUOTA_LEDGER_ERROR";

/// 本轮的 quota_request_id 不是 UUID；`retryable = false`。
pub const QUOTA_REQUEST_INVALID: &str = "QUOTA_REQUEST_INVALID";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quota_ledger_codes_lock_values() {
        assert_eq!(QUOTA_LEDGER_BUSY, "QUOTA_LEDGER_BUSY");
        assert_eq!(QUOTA_LEDGER_ERROR, "QUOTA_LEDGER_ERROR");
    }
}
