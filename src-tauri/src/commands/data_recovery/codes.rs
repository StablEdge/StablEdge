/// 扫描候选目录失败（配置目录不可读等）。
pub const SCAN_FAILED: &str = "DATA_RECOVERY_SCAN_FAILED";
/// 传入的源目录不在候选集合内（不是本机 identity scope 目录、或就是当前目录）。
pub const SOURCE_REJECTED: &str = "DATA_RECOVERY_SOURCE_REJECTED";
/// 源目录是本机候选目录，但不能证明属于当前登录账号（不同租户、不同后端账号 ID、
/// 缺少后端账号 ID 标签、v0 扁平目录或未登录）；inspect / approve / apply 一律拒绝。
pub const SOURCE_NOT_OWNED: &str = "DATA_RECOVERY_SOURCE_NOT_OWNED";
/// 源库快照 / 迁移失败（源 schema 比当前应用新、文件损坏等）。
pub const SOURCE_DB_UNREADABLE: &str = "DATA_RECOVERY_SOURCE_DB_UNREADABLE";
/// 打开当前账号 `user.db` 失败。
pub const TARGET_DB_FAILED: &str = "DATA_RECOVERY_TARGET_DB_FAILED";
/// RecoverySession journal 缺失、损坏或无法耐久化。
pub const SESSION_FAILED: &str = "DATA_RECOVERY_SESSION_FAILED";
/// 批准后源 fingerprint、目标 scope 或 plan hash 已变化。
pub const PLAN_STALE: &str = "DATA_RECOVERY_PLAN_STALE";
