//! 沙箱启动登记经 `&dyn HostPaths` 取目录。进程级登记只认第一次、且另有用例
//! （`protected_contain_tests::detect_includes_registered_app_identifier_dirs`）独占，这里只测取目录。

use super::*;
use crate::host::paths::IdentifierDirs;

const LOCAL_DATA: &str = "local";
const CACHE: &str = "cache";
const LOG: &str = "log";

struct FakePaths(IdentifierDirs);

impl HostPaths for FakePaths {
    fn resource_dir(&self) -> Option<PathBuf> {
        None
    }

    fn app_cache_dir(&self) -> Option<PathBuf> {
        self.0.cache.clone()
    }

    fn identifier_dirs(&self) -> IdentifierDirs {
        self.0.clone()
    }
}

#[test]
fn startup_dirs_come_from_host_paths_in_registration_order() {
    let paths = FakePaths(IdentifierDirs {
        local_data: Some(PathBuf::from(LOCAL_DATA)),
        data: None,
        cache: Some(PathBuf::from(CACHE)),
        config: None,
        log: Some(PathBuf::from(LOG)),
    });
    let dirs = startup_dirs(&paths);
    assert_eq!(
        dirs,
        vec![
            PathBuf::from(LOCAL_DATA),
            PathBuf::from(CACHE),
            PathBuf::from(LOG)
        ]
    );
}

#[test]
fn host_without_identifier_dirs_yields_an_empty_list() {
    assert!(startup_dirs(&FakePaths(IdentifierDirs::default())).is_empty());
}
