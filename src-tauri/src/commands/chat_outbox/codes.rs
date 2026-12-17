//! `chat_outbox_*` 的专属错误码，登记见 `docs/error-codes.md`。读写 user.db 失败沿用
//! `thread_*` 域的 `THREAD_OP_FAILED`，不另造存储码。

/// 写入时正文与附带字段合计超过 `OUTBOX_ENTRY_MAX_BYTES`（256 KiB）。前端不写 outbox、
/// 只记 warn，发送照常进行（不可重试）。
pub const CHAT_OUTBOX_TOO_LARGE: &str = "CHAT_OUTBOX_TOO_LARGE";
