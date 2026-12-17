//! `updates_background_download` / `updates_staged_*` 命令的错误码。
//!
//! 命令层映射为 [`crate::commands::error::SerializableError`] 时 `code` 只取本文件常量；
//! 前端 `src/platform/errorCodes.ts` 与 `docs/error-codes.md` 同步登记。

/// 这个构建没有配置更新通道（本地构建、fork），更新插件没有注册。
pub const UPDATE_STAGING_NOT_CONFIGURED: &str = "UPDATE_STAGING_NOT_CONFIGURED";
/// 已经有一次后台下载在进行，或者安装包已经交给安装器、应用正在退出。
pub const UPDATE_STAGING_IN_PROGRESS: &str = "UPDATE_STAGING_IN_PROGRESS";
/// 界面要的那个版本现在不是更新服务器给出的版本（没有更新，或者又出了更新的版本）。
pub const UPDATE_STAGING_VERSION_UNAVAILABLE: &str = "UPDATE_STAGING_VERSION_UNAVAILABLE";
/// 查询、下载或验签失败。
pub const UPDATE_STAGING_DOWNLOAD_FAILED: &str = "UPDATE_STAGING_DOWNLOAD_FAILED";
/// 更新包不是单个可执行安装包，或者当前平台不走这条路径。
pub const UPDATE_STAGING_PACKAGE_UNSUPPORTED: &str = "UPDATE_STAGING_PACKAGE_UNSUPPORTED";
/// 安装包写不进缓存目录。
pub const UPDATE_STAGING_WRITE_FAILED: &str = "UPDATE_STAGING_WRITE_FAILED";
/// 要安装的版本没有下载好，或者磁盘上的文件已经不是下载时那一份。
pub const UPDATE_STAGED_NOT_FOUND: &str = "UPDATE_STAGED_NOT_FOUND";
/// 安装器进程启动失败。
pub const UPDATE_STAGED_LAUNCH_FAILED: &str = "UPDATE_STAGED_LAUNCH_FAILED";
