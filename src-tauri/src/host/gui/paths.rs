//! GUI 路径实现：转调 tauri 路径解析器（`app.path()`）。

use super::super::paths::{HostPaths, IdentifierDirs};
use std::path::PathBuf;
use tauri::{AppHandle, Manager, Runtime};

/// GUI 实现用到的路径来源；单测用假实现替换。
pub trait PathSource: Send + Sync + 'static {
    fn resource_dir(&self) -> Option<PathBuf>;
    fn app_local_data_dir(&self) -> Option<PathBuf>;
    fn app_data_dir(&self) -> Option<PathBuf>;
    fn app_cache_dir(&self) -> Option<PathBuf>;
    fn app_config_dir(&self) -> Option<PathBuf>;
    fn app_log_dir(&self) -> Option<PathBuf>;
}

impl<R: Runtime> PathSource for AppHandle<R> {
    fn resource_dir(&self) -> Option<PathBuf> {
        self.path().resource_dir().ok()
    }

    fn app_local_data_dir(&self) -> Option<PathBuf> {
        self.path().app_local_data_dir().ok()
    }

    fn app_data_dir(&self) -> Option<PathBuf> {
        self.path().app_data_dir().ok()
    }

    fn app_cache_dir(&self) -> Option<PathBuf> {
        self.path().app_cache_dir().ok()
    }

    fn app_config_dir(&self) -> Option<PathBuf> {
        self.path().app_config_dir().ok()
    }

    fn app_log_dir(&self) -> Option<PathBuf> {
        self.path().app_log_dir().ok()
    }
}

/// 逐项取以应用标识命名的目录。
pub fn identifier_dirs_of<P: PathSource + ?Sized>(source: &P) -> IdentifierDirs {
    IdentifierDirs {
        local_data: source.app_local_data_dir(),
        data: source.app_data_dir(),
        cache: source.app_cache_dir(),
        config: source.app_config_dir(),
        log: source.app_log_dir(),
    }
}

/// GUI 路径实现。
pub struct GuiHostPaths<P: PathSource> {
    source: P,
}

impl<P: PathSource> GuiHostPaths<P> {
    pub fn new(source: P) -> Self {
        Self { source }
    }
}

impl<P: PathSource> HostPaths for GuiHostPaths<P> {
    fn resource_dir(&self) -> Option<PathBuf> {
        self.source.resource_dir()
    }

    fn app_cache_dir(&self) -> Option<PathBuf> {
        self.source.app_cache_dir()
    }

    fn identifier_dirs(&self) -> IdentifierDirs {
        identifier_dirs_of(&self.source)
    }
}
