//! 登记在 `<local_app_dir>` 下（账号目录之外）的域：位置、生命周期、能不能重建
//! （自 registry_tests.rs 原样迁出，那边超过了行数基线）。

use super::tests::USER_ROOT_TOKEN;
use super::*;

/// Skill 运行快照缓存（Q-87）：可重建、敏感（含脚本源码）。Q-94 起在 user_root 之外的
/// `<local_app_dir>/ss/<account_key>`；升级前的位置登记为 Legacy 域，与宿主升级清理的旧根一致。
#[test]
fn skill_snapshot_cache_is_registered_as_rebuildable() {
    let find = |id: &str| {
        STORAGE_DOMAINS
            .iter()
            .find(|domain| domain.id == id)
            .unwrap_or_else(|| panic!("{id} not registered"))
    };
    let domain = find(crate::security::skill_script::snapshot_cache::SNAPSHOT_CACHE_DOMAIN_ID);
    let location = format!(
        "<local_app_dir>/{}/<account_key>",
        crate::storage::data_root::SKILL_SNAPSHOT_DIR
    );
    assert_eq!(domain.location, location);
    assert!(!domain.location.starts_with(USER_ROOT_TOKEN));
    assert_eq!(domain.lifecycle, Lifecycle::Active);
    let legacy = find("user.legacy_skill_snapshot_cache");
    let actual = crate::security::skill_script::snapshot_cache::legacy_cache_root(
        std::path::Path::new(USER_ROOT_TOKEN),
    );
    assert_eq!(legacy.location, actual.to_string_lossy().replace('\\', "/"));
    assert_eq!(legacy.lifecycle, Lifecycle::Legacy);
    for domain in [domain, legacy] {
        assert_eq!(domain.adapter, AdapterKind::Directory);
        assert!(domain.rebuildable);
        assert!(domain.sensitive);
    }
}

/// Linux 上 Skill 脚本调用的临时目录：机器级（不分账号，所以账号 reset 不删它）、可重建、敏感；
/// 位置里的目录名与宿主实际用的常量是同一个。
#[test]
fn sandbox_tmp_is_registered_as_a_rebuildable_machine_directory() {
    let domain = machine_directory(
        "machine.sandbox_tmp",
        crate::storage::data_root::SANDBOX_TMP_DIR,
    );
    assert!(domain.sensitive);
}

/// Linux 上 sidecar、渠道连接器的解包目录：同样是机器级、可重建；里面只有安装包解出来的代码和资源，
/// 不算敏感。
#[test]
fn unpack_tmp_is_registered_as_a_rebuildable_machine_directory() {
    let domain = machine_directory(
        "machine.unpack_tmp",
        crate::storage::data_root::UNPACK_TMP_DIR,
    );
    assert!(!domain.sensitive);
}

/// 登记在 `<local_app_dir>/<dir_name>` 的机器级、可重建、没有依赖的目录域。
fn machine_directory(id: &str, dir_name: &str) -> &'static StorageDomainDefinition {
    let domain = STORAGE_DOMAINS
        .iter()
        .find(|domain| domain.id == id)
        .unwrap_or_else(|| panic!("{id} not registered"));
    assert_eq!(domain.location, format!("<local_app_dir>/{dir_name}"));
    assert_eq!(domain.scope, ScopeKind::Machine);
    assert_eq!(domain.adapter, AdapterKind::Directory);
    assert_eq!(domain.lifecycle, Lifecycle::Active);
    assert!(domain.rebuildable);
    assert!(domain.dependencies.is_empty());
    domain
}
