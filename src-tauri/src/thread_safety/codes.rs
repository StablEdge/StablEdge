//! 对话安全档命令错误码（docs/mode/手机安全档契约.md §8.2），同步登记在 `docs/error-codes.md`。

/// 写 `user.db` 失败：状态与 revision 都没变（全局写入时 sidecar 可能已改，见 §7.2 末段）。
pub const THREAD_SAFETY_STORAGE_FAILED: &str = "THREAD_SAFETY_STORAGE_FAILED";
/// 对话不存在（已删除）。
pub const THREAD_SAFETY_NOT_FOUND: &str = "THREAD_SAFETY_NOT_FOUND";
/// `level` 不是 `confirm` / `auto_allow`。
pub const THREAD_SAFETY_INVALID_LEVEL: &str = "THREAD_SAFETY_INVALID_LEVEL";
/// PUT sidecar 失败或超时，revision 与缓存都没变。
pub const THREAD_SAFETY_GLOBAL_WRITE_FAILED: &str = "THREAD_SAFETY_GLOBAL_WRITE_FAILED";

// ── 常量（契约 §7.9） ─────────────────────────────────────
pub const PHONE_RELAX_TTL_MS: i64 = 7_200_000;
pub const THREAD_SAFETY_MAX_ENTRIES: usize = 2000;
pub const THREAD_SAFETY_GLOBAL_PUT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);
pub const APP_META_KEY_THREAD_SAFETY_REVISION: &str = "thread_safety_revision";
pub const APP_META_KEY_THREAD_SAFETY_IMPORTED: &str = "thread_safety_imported";
/// 前端新对话草稿键，不是真实对话。
pub const DRAFT_KEY: &str = "__draft__";
