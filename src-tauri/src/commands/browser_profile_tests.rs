//! `browser_profile.rs` 的单测：旧版共享 Profile 的分步复制与校验、冷开探测拒收损坏的 SQLite，
//! 以及重置数据时只取消本账号那份待复制的迁移。

use super::*;
use crate::commands::browser_profile_pending::cancel_pending_profile_migration;
use tempfile::tempdir;

#[test]
fn staged_copy_is_complete_and_legacy_is_retained() {
    let root = tempdir().unwrap();
    let source = root.path().join("legacy");
    let staging = root.path().join("staging");
    std::fs::create_dir_all(source.join("Default").join("Local Storage")).unwrap();
    std::fs::write(source.join("Default").join("Cookies"), b"cookie-data").unwrap();
    copy_tree(&source, &staging).unwrap();
    assert_eq!(
        tree_digest(&source).unwrap(),
        tree_digest(&staging).unwrap()
    );
    assert!(source.join("Default").join("Cookies").is_file());
}

#[test]
fn cold_probe_rejects_corrupt_sqlite_without_touching_legacy() {
    let root = tempdir().unwrap();
    let legacy = root.path().join("legacy");
    let staging = root.path().join("staging");
    std::fs::create_dir_all(legacy.join("Default")).unwrap();
    let corrupt = [
        b"SQLite format 3\0".as_slice(),
        b"not-a-valid-database".as_slice(),
    ]
    .concat();
    std::fs::write(legacy.join("Default").join("Cookies"), &corrupt).unwrap();
    copy_tree(&legacy, &staging).unwrap();

    assert!(cold_probe(&staging).is_err());
    assert_eq!(
        std::fs::read(legacy.join("Default").join("Cookies")).unwrap(),
        corrupt
    );
}

#[test]
fn reset_cancels_only_the_matching_accounts_pending_copy() {
    let root = tempdir().unwrap();
    let config = root.path().join("config");
    let user = config.join("tenants").join("t").join("users").join("u");
    let other = config.join("tenants").join("t").join("users").join("other");
    let marker = pending_path(&config);
    persist_json(
        &marker,
        &PendingMigration {
            schema_version: 1,
            source: root.path().join("legacy"),
            target: default_profile_dir(&user),
        },
    )
    .unwrap();

    cancel_pending_profile_migration(&config, &other).unwrap();
    assert!(marker.is_file());
    cancel_pending_profile_migration(&config, &user).unwrap();
    assert!(!marker.exists());
}
