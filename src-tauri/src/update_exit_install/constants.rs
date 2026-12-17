//! 退出时静默安装用到的常量。

pub(crate) const LOG_TARGET: &str = "stabledge::update_exit_install";

/// 退出时静默安装传给内核（NSIS 安装包）的参数。`/S` 静默；`/UPDATE` 让内核按更新处理：不动快捷方式、
/// 不装 WebView2，旧卸载器什么都不删。
///
/// **不能带 `/R`**：带了内核装完会把应用重新拉起来，而这条路径是用户刚退出。
/// 也不能带 `/P`：那是强制更新用的进度窗。
pub(crate) const INSTALLER_ARGS: [&str; 2] = ["/S", "/UPDATE"];

/// 核对安装包哈希时每次读入的字节数。
pub(crate) const HASH_READ_CHUNK_BYTES: usize = 1024 * 1024;

/// 非 Windows 平台不能启动内核安装包时的报错文本。
#[cfg(not(target_os = "windows"))]
pub(crate) const UNSUPPORTED_PLATFORM: &str = "launching the update installer is Windows-only";
