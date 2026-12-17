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

/// Linux 上由更新安装小程序（`stabledge-update-helper`，经 pkexec 提权）安装时的错误码。
/// 小程序的每一种结果各对一个码，前端按码给文案；对照表见 `docs/error-codes.md` §7.2。
#[cfg(any(target_os = "linux", test))]
pub mod linux {
    /// 这个构建没带更新安装小程序（开发构建、没开更新的包）：不支持应用内安装。
    pub const UPDATE_LINUX_HELPER_MISSING: &str = "UPDATE_LINUX_HELPER_MISSING";
    /// 系统里没有 pkexec。
    pub const UPDATE_LINUX_ELEVATOR_MISSING: &str = "UPDATE_LINUX_ELEVATOR_MISSING";
    /// 小程序 10：调用不对（参数、文件属主、大小）。
    pub const UPDATE_LINUX_BAD_REQUEST: &str = "UPDATE_LINUX_BAD_REQUEST";
    /// 小程序 11：签名不对。宿主已丢掉这份安装包。
    pub const UPDATE_LINUX_BAD_SIGNATURE: &str = "UPDATE_LINUX_BAD_SIGNATURE";
    /// 小程序 12：包的类型、包名、架构、版本格式不对。宿主已丢掉这份安装包。
    pub const UPDATE_LINUX_BAD_PACKAGE: &str = "UPDATE_LINUX_BAD_PACKAGE";
    /// 小程序 13：包的版本不比已装的高。宿主已丢掉这份安装包。
    pub const UPDATE_LINUX_NOT_NEWER: &str = "UPDATE_LINUX_NOT_NEWER";
    /// 小程序 14：系统状态不对（查不到已装的包、没有 apt-get / dnf 等），要手动安装。
    pub const UPDATE_LINUX_SYSTEM_STATE: &str = "UPDATE_LINUX_SYSTEM_STATE";
    /// 小程序 15：签名用的密钥这个版本不认识，要手动安装。
    pub const UPDATE_LINUX_UNKNOWN_KEY: &str = "UPDATE_LINUX_UNKNOWN_KEY";
    /// 小程序 16：用户把包锁住不升（`apt-mark hold`）。
    pub const UPDATE_LINUX_PACKAGE_HELD: &str = "UPDATE_LINUX_PACKAGE_HELD";
    /// 小程序 20：包管理器一直被占用。可以稍后重试，界面不自动重试。
    pub const UPDATE_LINUX_PKG_MANAGER_BUSY: &str = "UPDATE_LINUX_PKG_MANAGER_BUSY";
    /// 小程序 21：没装上，旧版还在；`message` 带包管理器输出的最后一段。
    pub const UPDATE_LINUX_INSTALL_FAILED: &str = "UPDATE_LINUX_INSTALL_FAILED";
    /// 小程序 22：磁盘空间不够。
    pub const UPDATE_LINUX_NO_SPACE: &str = "UPDATE_LINUX_NO_SPACE";
    /// 小程序 23：装到一半，要手动安装；`message` 带包管理器输出的最后一段。
    pub const UPDATE_LINUX_INSTALL_INCOMPLETE: &str = "UPDATE_LINUX_INSTALL_INCOMPLETE";
    /// 小程序 30：已有一个小程序在跑。
    pub const UPDATE_LINUX_HELPER_BUSY: &str = "UPDATE_LINUX_HELPER_BUSY";
    /// pkexec 126：用户在授权框点了取消。
    pub const UPDATE_LINUX_AUTH_CANCELLED: &str = "UPDATE_LINUX_AUTH_CANCELLED";
    /// pkexec 127：没有权限、授权出错或系统里没有授权代理。
    pub const UPDATE_LINUX_AUTH_FAILED: &str = "UPDATE_LINUX_AUTH_FAILED";
    /// 小程序没写出看得懂的结果，或者给了这个版本不认识的码。
    pub const UPDATE_LINUX_UNKNOWN_RESULT: &str = "UPDATE_LINUX_UNKNOWN_RESULT";
}
