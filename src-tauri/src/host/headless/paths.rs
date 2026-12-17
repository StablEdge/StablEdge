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
//! 资源目录是可执行文件所在目录（纯终端 zip 把资源和 `stabledge-host` 放在一起）。

use super::super::constants::APP_IDENTIFIER;
use super::super::paths::{HostPaths, IdentifierDirs};
use std::path::{Path, PathBuf};

/// 日志子目录名（同 tauri `app_log_dir` 在 Windows / Linux 上的规则）。
const LOG_DIR: &str = "logs";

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
            exe_dir(),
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
    fn missing_roots_stay_missing() {
        let paths = HeadlessPaths::from_roots(&SystemRoots::default(), None);
        assert_eq!(paths.identifier_dirs(), IdentifierDirs::default());
        assert_eq!(paths.resource_dir(), None);
    }
}
