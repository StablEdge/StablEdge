//! `app_autostart_*` 域集中错误码（对应《工程化强制性要求》§九 E1）。
//!
//! 命令层映射为 [`crate::commands::error::SerializableError`] 时 `code` 只取本文件常量；
//! 前端 `src/platform/errorCodes.ts` 与 `docs/error-codes.md` 同步登记。

/// 读取开机启动项失败（注册表读失败等）。
pub const AUTOSTART_READ_FAILED: &str = "AUTOSTART_READ_FAILED";
/// 写入 / 删除开机启动项失败，或取不到当前可执行文件路径。
pub const AUTOSTART_WRITE_FAILED: &str = "AUTOSTART_WRITE_FAILED";
/// 当前平台暂不支持开机启动（macOS 尚未实现）。Windows 构建不会发出（两种平台都引用，见 `set`）。
pub const AUTOSTART_UNSUPPORTED: &str = "AUTOSTART_UNSUPPORTED";
