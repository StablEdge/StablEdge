//! `diagnostics_*` 诊断域集中错误码（对应《工程化强制性要求》§九 E1）。
//!
//! 命令层映射为 [`crate::commands::error::SerializableError`] 时 `code` 只取本文件常量；
//! 前端 `src/platform/errorCodes.ts` 与 `docs/error-codes.md` §8 同步登记。

/// 日志包保存对话框打开失败（后台线程异常）。
pub const DIAG_BUNDLE_DIALOG_FAILED: &str = "DIAG_BUNDLE_DIALOG_FAILED";
/// 日志包收集或写入 zip 失败（目标目录不可写、磁盘满等）。
pub const DIAG_BUNDLE_WRITE_FAILED: &str = "DIAG_BUNDLE_WRITE_FAILED";
/// 启动失败页「打开数据目录」失败（目录不存在或资源管理器没能启动）。
pub const DIAGNOSTICS_DATA_DIR_OPEN_FAILED: &str = "DIAGNOSTICS_DATA_DIR_OPEN_FAILED";
/// 「只重置界面偏好」被拒：当前启动失败不是界面偏好升级失败，或宿主没记下 `ui_prefs.db` 的位置。
pub const DIAGNOSTICS_UI_PREFS_RESET_NOT_ALLOWED: &str = "DIAGNOSTICS_UI_PREFS_RESET_NOT_ALLOWED";
/// 「只重置界面偏好」改名备份失败（文件被占用、无权限等），message 带系统错误；已改名的文件会尽量改回。
pub const DIAGNOSTICS_UI_PREFS_RESET_FAILED: &str = "DIAGNOSTICS_UI_PREFS_RESET_FAILED";
