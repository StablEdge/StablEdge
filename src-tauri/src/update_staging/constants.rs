//! 更新安装包后台下载与落盘用到的常量。

use std::time::Duration;

pub(crate) const LOG_TARGET: &str = "stabledge::update_staging";

/// 启动时清理旧安装包的线程名。
pub(crate) const SWEEP_THREAD_NAME: &str = "update-staging-sweep";

/// 更新插件在应用配置 `plugins` 里的键。没有这段配置时插件不会注册，本模块什么都不做。
pub(crate) const UPDATER_PLUGIN_KEY: &str = "updater";

/// 应用缓存目录下放安装包的子目录。
pub(crate) const STAGING_DIR: &str = "updates";

/// 宿主取不到应用缓存目录时，落盘失败的错误文案。
pub(crate) const STAGING_CACHE_DIR_MISSING: &str = "app cache directory unavailable";

/// 安装包文件名是 `<前缀><版本号><后缀>`；清理目录时只认这个形状的文件，别的一概不碰。
pub(crate) const INSTALLER_FILE_PREFIX: &str = "update-";
pub(crate) const INSTALLER_FILE_SUFFIX: &str = "-setup.exe";

/// 只在某个平台上落盘的安装包后缀（同样带 [`INSTALLER_FILE_PREFIX`] 前缀）。清理目录时也认它们。
#[cfg(target_os = "linux")]
pub(crate) const PLATFORM_PACKAGE_SUFFIXES: [&str; 2] = [
    super::linux_constants::DEB_EXTENSION,
    super::linux_constants::RPM_EXTENSION,
];
#[cfg(not(target_os = "linux"))]
pub(crate) const PLATFORM_PACKAGE_SUFFIXES: [&str; 0] = [];

/// 写入中的文件先带这个后缀，写完再改名，写了一半的文件不会被当成安装包。
pub(crate) const PARTIAL_FILE_SUFFIX: &str = ".part";

/// 版本号里除字母数字外允许出现的字符。含其它字符的版本号不拿来拼文件名。
pub(crate) const VERSION_PUNCTUATION: [char; 3] = ['.', '-', '+'];

/// Windows 可执行文件开头的两个字节。本模块只落盘 NSIS 安装包（单个 exe），
/// 压缩包或 MSI 形态的更新包不处理，交回前台的「下载并安装」。Linux 落盘的是 deb / rpm，不编（测试里仍编）。
#[cfg(any(not(target_os = "linux"), test))]
pub(crate) const EXECUTABLE_MAGIC: [u8; 2] = *b"MZ";

/// 向更新服务器查询版本的时限，和界面检查更新用的时限一致。
pub(crate) const CHECK_TIMEOUT: Duration = Duration::from_secs(30);

/// 整包下载的时限。超时按失败处理，下次检查时从头再下；
/// 没有时限的话，连接半死不活时会一直占着「下载中」，之后的下载请求全部被拒。
pub(crate) const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30 * 60);

/// 「重启并更新」传给内核（NSIS 安装包）的参数：`/P` 只显示进度窗，`/UPDATE` 按更新处理
/// （不动快捷方式、不装 WebView2），`/R` 装完把应用重新打开。Linux 由安装小程序装，不编。
#[cfg(not(target_os = "linux"))]
pub(crate) const RESTART_INSTALL_ARGS: [&str; 3] = ["/P", "/UPDATE", "/R"];
