//! 纯终端宿主的路径实现：没有 tauri 配置，按 [`APP_IDENTIFIER`] 自己拼，规则对齐 tauri 的
//! `app.path().app_*_dir()`（同一台机器上两种宿主登记给沙箱的目录一致）：
//!
//! | 项 | 目录 |
//! |---|---|
//! | config | `dirs::config_dir()/<id>` |
//! | data | `dirs::data_dir()/<id>` |
//! | local_data | `dirs::data_local_dir()/<id>` |
//! | cache | `dirs::cache_dir()/<id>` |
//! | log | `dirs::data_local_dir()/<id>/logs` |
//!
//! 资源目录分两种布局（[`resource_dir_for`]）：
//!
//! - 装成 deb / rpm：宿主 `<包名>-host` 在 `/usr/bin`，资源在 `/usr/lib/<包名>`（包名见
//!   [`crate::linux_package_layout::PACKAGE_NAME`]：官方版 `stabledge`，Me `stabledge-me`），认法是
//!   `<程序目录>/../lib/<包名>/package-kind` 在（纯终端包的包型标记文件，见
//!   `package_identity::PACKAGE_KIND_FILE`）；
//! - 其余（纯终端 zip、Windows）：资源和 `stabledge-host` 放在一起，就是可执行文件所在目录。

use super::super::constants::APP_IDENTIFIER;
use super::super::paths::{HostPaths, IdentifierDirs};
use crate::linux_package_layout::PACKAGE_NAME;
use std::path::{Path, PathBuf};

/// 日志子目录名（同 tauri `app_log_dir` 在 Windows / Linux 上的规则）。
const LOG_DIR: &str = "logs";
/// 装成 deb / rpm 时资源目录相对安装前缀的位置（`/usr` + `lib/<包名>`，同出包脚本的 `INSTALL_PREFIX`）。
const PACKAGED_RESOURCE_SUBDIR: [&str; 2] = ["lib", PACKAGE_NAME];
/// 包型标记文件名（出包脚本 `PACKAGE_KIND_FILE` 的文件名部分）。
const PACKAGE_KIND_MARKER: &str = "package-kind";

/// 纯终端宿主路径实现。
#[derive(Debug, Clone)]
pub struct HeadlessPaths {
    dirs: IdentifierDirs,
    resource_dir: Option<PathBuf>,
}

impl HeadlessPaths {
    /// 按当前用户的系统目录与可执行文件位置取。
    pub fn detect() -> Self {
        Self::from_roots(
            &SystemRoots {
                config: dirs::config_dir(),
                data: dirs::data_dir(),
                local_data: dirs::data_local_dir(),
                cache: dirs::cache_dir(),
            },
            resource_dir_for(exe_dir(), Path::is_file),
        )
    }

    /// 由各系统根目录拼出以应用标识命名的目录（纯函数，单测用）。
    pub fn from_roots(roots: &SystemRoots, resource_dir: Option<PathBuf>) -> Self {
        let under = |root: &Option<PathBuf>| root.as_deref().map(|root| root.join(APP_IDENTIFIER));
        Self {
            dirs: IdentifierDirs {
                local_data: under(&roots.local_data),
                data: under(&roots.data),
                cache: under(&roots.cache),
                config: under(&roots.config),
                log: under(&roots.local_data).map(|dir| dir.join(LOG_DIR)),
            },
            resource_dir,
        }
    }
}

/// 系统级根目录（`dirs` crate 的取值；取不到的为 `None`）。
#[derive(Debug, Clone, Default)]
pub struct SystemRoots {
    pub config: Option<PathBuf>,
    pub data: Option<PathBuf>,
    pub local_data: Option<PathBuf>,
    pub cache: Option<PathBuf>,
}

fn exe_dir() -> Option<PathBuf> {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
}

/// 由程序所在目录定资源目录（纯函数，`is_file` 注入便于单测）：`<程序目录>/../lib/<包名>` 里有包型
/// 标记文件时是装成 deb / rpm 的布局，用它；否则用程序所在目录。
fn resource_dir_for(exe_dir: Option<PathBuf>, is_file: impl Fn(&Path) -> bool) -> Option<PathBuf> {
    let exe_dir = exe_dir?;
    let packaged = exe_dir.parent().map(|prefix| {
        PACKAGED_RESOURCE_SUBDIR
            .iter()
            .fold(prefix.to_path_buf(), |dir, part| dir.join(part))
    });
    match packaged {
        Some(dir) if is_file(&dir.join(PACKAGE_KIND_MARKER)) => Some(dir),
        _ => Some(exe_dir),
    }
}

impl HostPaths for HeadlessPaths {
    fn resource_dir(&self) -> Option<PathBuf> {
        self.resource_dir.clone()
    }

    fn app_cache_dir(&self) -> Option<PathBuf> {
        self.dirs.cache.clone()
    }

    fn identifier_dirs(&self) -> IdentifierDirs {
        self.dirs.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identifier_dirs_follow_the_tauri_rules() {
        let root = PathBuf::from("r");
        let roots = SystemRoots {
            config: Some(root.join("c")),
            data: Some(root.join("d")),
            local_data: Some(root.join("l")),
            cache: Some(root.join("k")),
        };
        let paths = HeadlessPaths::from_roots(&roots, Some(root.join("bin")));
        let dirs = paths.identifier_dirs();
        assert_eq!(dirs.config, Some(root.join("c").join(APP_IDENTIFIER)));
        assert_eq!(dirs.data, Some(root.join("d").join(APP_IDENTIFIER)));
        assert_eq!(dirs.local_data, Some(root.join("l").join(APP_IDENTIFIER)));
        assert_eq!(dirs.cache, Some(root.join("k").join(APP_IDENTIFIER)));
        assert_eq!(
            dirs.log,
            Some(root.join("l").join(APP_IDENTIFIER).join(LOG_DIR))
        );
        assert_eq!(paths.app_cache_dir(), dirs.cache);
        assert_eq!(paths.resource_dir(), Some(root.join("bin")));
    }

    #[test]
    fn packaged_layout_uses_lib_package_name() {
        let prefix = PathBuf::from("usr");
        let resources = prefix.join("lib").join(PACKAGE_NAME);
        let marker = resources.join(PACKAGE_KIND_MARKER);
        let got = resource_dir_for(Some(prefix.join("bin")), |p| p == marker);
        assert_eq!(got, Some(resources));
    }

    #[test]
    fn zip_layout_keeps_the_exe_dir() {
        let exe_dir = PathBuf::from("opt").join("stabledge-tui");
        let got = resource_dir_for(Some(exe_dir.clone()), |_| false);
        assert_eq!(got, Some(exe_dir));
    }

    #[test]
    fn lib_dir_without_marker_keeps_the_exe_dir() {
        let prefix = PathBuf::from("usr");
        let exe_dir = prefix.join("bin");
        let other = prefix.join("lib").join(PACKAGE_NAME).join("tap.json");
        let got = resource_dir_for(Some(exe_dir.clone()), |p| p == other);
        assert_eq!(got, Some(exe_dir));
        assert_eq!(resource_dir_for(None, |_| true), None);
    }

    #[test]
    fn missing_roots_stay_missing() {
        let paths = HeadlessPaths::from_roots(&SystemRoots::default(), None);
        assert_eq!(paths.identifier_dirs(), IdentifierDirs::default());
        assert_eq!(paths.resource_dir(), None);
    }
}
