//! 宿主路径接口。

use std::path::PathBuf;

/// 以应用标识命名的各目录；取不到的项为 `None`。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct IdentifierDirs {
    pub local_data: Option<PathBuf>,
    pub data: Option<PathBuf>,
    pub cache: Option<PathBuf>,
    pub config: Option<PathBuf>,
    pub log: Option<PathBuf>,
}

impl IdentifierDirs {
    /// 按 local_data → data → cache → config → log 摊平并跳过缺项；顺序与改造前
    /// `app_lifecycle::setup::register_app_identifier_dirs` 的登记顺序一致。
    pub fn into_vec(self) -> Vec<PathBuf> {
        [
            self.local_data,
            self.data,
            self.cache,
            self.config,
            self.log,
        ]
        .into_iter()
        .flatten()
        .collect()
    }
}

/// 宿主路径能力。
pub trait HostPaths: Send + Sync + 'static {
    /// 随包资源目录。
    fn resource_dir(&self) -> Option<PathBuf>;
    /// 以应用标识命名的缓存目录。
    fn app_cache_dir(&self) -> Option<PathBuf>;
    /// 以应用标识命名的全部目录。
    fn identifier_dirs(&self) -> IdentifierDirs;
}
