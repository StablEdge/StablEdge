//! GUI 路径实现：逐项映射与登记顺序。
//!
//! 与真实 `app.path()` 的对照需要 mock App，Windows 上 `tauri::test` 起不来（见
//! `app_lifecycle::setup` 的 `setup_smoke`），这里只验证映射本身。

use super::paths::{identifier_dirs_of, GuiHostPaths, PathSource};
use crate::host::paths::{HostPaths, IdentifierDirs};
use std::path::PathBuf;

const RESOURCE: &str = "resource";
const LOCAL_DATA: &str = "local-data";
const DATA: &str = "data";
const CACHE: &str = "cache";
const CONFIG: &str = "config";
const LOG: &str = "log";

/// 每个方法返回不同路径；`partial` 时 data 与 log 取不到。
struct FakeSource {
    partial: bool,
}

fn dir(name: &str) -> Option<PathBuf> {
    Some(PathBuf::from(name))
}

impl PathSource for FakeSource {
    fn resource_dir(&self) -> Option<PathBuf> {
        dir(RESOURCE)
    }

    fn app_local_data_dir(&self) -> Option<PathBuf> {
        dir(LOCAL_DATA)
    }

    fn app_data_dir(&self) -> Option<PathBuf> {
        if self.partial {
            None
        } else {
            dir(DATA)
        }
    }

    fn app_cache_dir(&self) -> Option<PathBuf> {
        dir(CACHE)
    }

    fn app_config_dir(&self) -> Option<PathBuf> {
        dir(CONFIG)
    }

    fn app_log_dir(&self) -> Option<PathBuf> {
        if self.partial {
            None
        } else {
            dir(LOG)
        }
    }
}

#[test]
fn identifier_dirs_map_each_resolver_method() {
    let dirs = identifier_dirs_of(&FakeSource { partial: false });
    assert_eq!(
        dirs,
        IdentifierDirs {
            local_data: dir(LOCAL_DATA),
            data: dir(DATA),
            cache: dir(CACHE),
            config: dir(CONFIG),
            log: dir(LOG),
        }
    );
}

#[test]
fn into_vec_keeps_the_setup_registration_order() {
    let dirs = identifier_dirs_of(&FakeSource { partial: false }).into_vec();
    let expected: Vec<PathBuf> = [LOCAL_DATA, DATA, CACHE, CONFIG, LOG]
        .into_iter()
        .map(PathBuf::from)
        .collect();
    assert_eq!(dirs, expected);
}

#[test]
fn into_vec_skips_missing_dirs() {
    let dirs = identifier_dirs_of(&FakeSource { partial: true }).into_vec();
    let expected: Vec<PathBuf> = [LOCAL_DATA, CACHE, CONFIG]
        .into_iter()
        .map(PathBuf::from)
        .collect();
    assert_eq!(dirs, expected);
}

#[test]
fn gui_host_paths_forwards_to_the_source() {
    let paths = GuiHostPaths::new(FakeSource { partial: false });
    assert_eq!(paths.resource_dir(), dir(RESOURCE));
    assert_eq!(paths.app_cache_dir(), dir(CACHE));
    assert_eq!(
        paths.identifier_dirs(),
        identifier_dirs_of(&FakeSource { partial: false })
    );
}
