//! 安装来源：这份程序是怎么装到本机的，决定能不能走应用内更新。
//!
//! - [`InstallSource::Installer`]（默认）：NSIS / MSI 安装包装的，应用内更新照常；
//! - [`InstallSource::Npm`]：npm 启动器运行 `stabledge-tui.exe` 时设环境变量
//!   [`INSTALL_SOURCE_ENV`]`=`[`NPM_VALUE`]（名字和值与 npm 启动器约定好，不能改）；
//! - [`InstallSource::TerminalZip`]：纯终端 zip 解压的，exe 同目录有标记文件
//!   [`TERMINAL_ZIP_MARKER`]（`scripts/tui-dist-lib.mjs` 的 `TERMINAL_ZIP_MARKER` 打进包里）。
//!
//! 后两种都不能走应用内更新：图形版的更新器下载 NSIS 安装包后会把图形版装到别处，npm 装的
//! 应由 npm 管。所以非 Installer 时宿主不注册更新插件、拒绝后台下载、不登记退出时静默安装；
//! 终端桥的更新提示带上 `install_source`，客户端据此给出对应的更新办法。
//!
//! 判定只在 Windows 上做：Linux 线有自己的包身份机制（`package_identity::package_identity`），
//! 其他平台一律按 Installer，行为和加这个模块之前一样。
//!
//! 启动时（第一次取用时）算一次，之后缓存。

// 非 Windows 不判定，判定用的函数和常量只有单测用到。
#![cfg_attr(not(windows), allow(dead_code))]

use std::path::Path;
use std::sync::OnceLock;

/// 安装来源环境变量（npm 启动器设置）。`tui/src/bridge/spawn.rs` 拉起图形版宿主时会去掉它，
/// 免得安装包装的图形版被误认成 npm 版。
pub(crate) const INSTALL_SOURCE_ENV: &str = "STABLEDGE_INSTALL_SOURCE";
/// [`INSTALL_SOURCE_ENV`] 的 npm 取值。
pub(crate) const NPM_VALUE: &str = "npm";
/// 纯终端 zip 的标记文件，放在 exe 同级。与 `scripts/tui-dist-lib.mjs` 的
/// `TERMINAL_ZIP_MARKER` 必须一致（单测核对）。
pub(crate) const TERMINAL_ZIP_MARKER: &str = ".stabledge-terminal-zip";

/// 终端桥协议里的取值（`UpdateNotice.install_source`）。
const WIRE_INSTALLER: &str = "installer";
const WIRE_NPM: &str = "npm";
const WIRE_TERMINAL_ZIP: &str = "terminal_zip";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum InstallSource {
    Installer,
    Npm,
    TerminalZip,
}

impl InstallSource {
    /// 能不能走应用内更新（下载安装包、启动安装器、退出时静默安装）。
    pub(crate) fn allows_in_app_update(self) -> bool {
        self == Self::Installer
    }

    /// 终端桥协议里的写法。
    pub(crate) fn wire_name(self) -> &'static str {
        match self {
            Self::Installer => WIRE_INSTALLER,
            Self::Npm => WIRE_NPM,
            Self::TerminalZip => WIRE_TERMINAL_ZIP,
        }
    }
}

/// 判定（纯函数）：环境变量优先，其次看标记文件，都没有就是安装包。
/// `env_value` 是 [`INSTALL_SOURCE_ENV`] 的值（没设为 `None`），比较时去掉首尾空白、不分大小写。
pub(crate) fn classify(env_value: Option<&str>, marker_present: bool) -> InstallSource {
    if env_value.is_some_and(|value| value.trim().eq_ignore_ascii_case(NPM_VALUE)) {
        return InstallSource::Npm;
    }
    if marker_present {
        return InstallSource::TerminalZip;
    }
    InstallSource::Installer
}

/// 本进程的安装来源（第一次调用时判定，之后用缓存）。
pub(crate) fn current() -> InstallSource {
    static CACHED: OnceLock<InstallSource> = OnceLock::new();
    *CACHED.get_or_init(detect)
}

/// 本进程能不能走应用内更新。
pub(crate) fn allows_in_app_update() -> bool {
    current().allows_in_app_update()
}

#[cfg(windows)]
fn detect() -> InstallSource {
    let env_value = std::env::var(INSTALL_SOURCE_ENV).ok();
    let marker_present = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(has_marker))
        .unwrap_or(false);
    let source = classify(env_value.as_deref(), marker_present);
    tracing::info!(source = source.wire_name(), "install source detected");
    source
}

/// 非 Windows：不判定，按安装包处理（Linux 的包身份另有机制）。
#[cfg(not(windows))]
fn detect() -> InstallSource {
    InstallSource::Installer
}

/// `dir` 里有没有纯终端 zip 的标记文件。
fn has_marker(dir: &Path) -> bool {
    dir.join(TERMINAL_ZIP_MARKER).is_file()
}

#[cfg(test)]
#[path = "install_source_tests.rs"]
mod tests;
