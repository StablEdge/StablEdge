//! 对拍：安装器用的只读定位（`stabledge-storage-locator`）与宿主真实启动解析必须落到同一目录。
//! 宿主改了身份表结构或账号选取规则而共享 crate 没跟上时，这里会先失败。

use super::account_scope::resolve_startup_account_scope;
use crate::security::auth::{ScopeHints, SessionUsernameLookup};
use crate::security::AuthManager;
use crate::storage::db::{SYSTEM_DB_FILE, USER_DB_FILE};
use stabledge_storage_locator::{bridge_file_in, locate_current_account, SELF_CHECK_DIR_PREFIX};
use tempfile::tempdir;

const NO_KEYRING: SessionUsernameLookup<'static> = &|_, _| None;

#[test]
fn db_file_names_match_shared_crate() {
    assert_eq!(SYSTEM_DB_FILE, stabledge_storage_locator::SYSTEM_DB_FILE);
    assert_eq!(USER_DB_FILE, stabledge_storage_locator::USER_DB_FILE);
}

#[test]
fn local_account_locates_same_root_as_startup() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    auth.ensure_default_account().unwrap();

    let host = resolve_startup_account_scope(&auth, dir.path()).unwrap();
    let located = locate_current_account(dir.path()).unwrap().unwrap();

    assert_eq!(located.user_root, host.user_root);
    assert!(!located.backend);
}

#[test]
fn backend_account_locates_same_root_as_startup() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    auth.ensure_default_account().unwrap();
    auth.set_active_identity(
        "backend-user",
        "tenant-b",
        ScopeHints::default(),
        NO_KEYRING,
    )
    .unwrap();

    let host = resolve_startup_account_scope(&auth, dir.path()).unwrap();
    let located = locate_current_account(dir.path()).unwrap().unwrap();

    assert_eq!(located.user_root, host.user_root);
    assert!(located.backend);
}

/// 终端版自检：客户端用 `bridge_file_in(隔离根)` 找桥文件，宿主按 e2e 布局装隔离数据根后写桥文件，必须是同一个。
#[test]
fn self_check_bridge_file_matches_host_layout() {
    let base = std::path::Path::new("tmp").join(format!("{SELF_CHECK_DIR_PREFIX}1-2"));
    let root = crate::storage::data_root::DataRoot::e2e(&base);
    assert_eq!(
        crate::tui_bridge::bridge_file::path_in(&root.config_dir),
        bridge_file_in(&base)
    );
}
