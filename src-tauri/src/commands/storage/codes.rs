//! `thread_*` 域的细分错误码（域级兜底码 `THREAD_OP_FAILED` 仍在 `types::codes`）。
//!
//! 与前端 `src/platform/threadErrorCodes.ts` 的同名常量一一对齐，登记见 `docs/error-codes.md` §35。

/// 增量保存（`thread_messages_patch`）退避重试用尽仍拿不到 `user.db` 写锁。事务已回滚、
/// 正文版本没动，前端保留增量基线、退避后重发增量，不退回整段保存（`retryable = true`）。
pub const THREAD_MESSAGES_BUSY: &str = "THREAD_MESSAGES_BUSY";
