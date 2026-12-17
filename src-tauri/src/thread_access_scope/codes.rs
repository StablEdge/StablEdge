//! 对话访问范围的命令错误码与常量，同步登记在 `docs/error-codes.md` §19.2.1。

/// 读写 `user.db` 失败：状态与 revision 都没变。
pub const THREAD_ACCESS_SCOPE_STORAGE_FAILED: &str = "THREAD_ACCESS_SCOPE_STORAGE_FAILED";
/// 对话不存在（已删除，或传来的是新对话草稿键）。
pub const THREAD_ACCESS_SCOPE_NOT_FOUND: &str = "THREAD_ACCESS_SCOPE_NOT_FOUND";
/// `scope` 不是 `restricted` / `full`。
pub const THREAD_ACCESS_SCOPE_INVALID_VALUE: &str = "THREAD_ACCESS_SCOPE_INVALID_VALUE";

// ── 常量 ──────────────────────────────────────────────────
/// 与 `user_config.access_scope` 同一套取值。
pub const SCOPE_RESTRICTED: &str = "restricted";
pub const SCOPE_FULL: &str = "full";
pub const APP_META_KEY_THREAD_ACCESS_SCOPE_REVISION: &str = "thread_access_scope_revision";
/// 快照最多带多少条覆盖（按最近修改倒序截断）。
pub const THREAD_ACCESS_SCOPE_MAX_ENTRIES: usize = 2000;
/// 覆盖读失败后隔多久再试一次：期间一律按受限，不每次判定都去开库、刷日志。
pub const READ_RETRY_INTERVAL: std::time::Duration = std::time::Duration::from_secs(5);
