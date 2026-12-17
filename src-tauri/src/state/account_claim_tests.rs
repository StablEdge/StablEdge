//! `account_claim` 的单元测试（经 `#[path]` 挂成其子模块，可直接用私有项）。

use super::*;
use crate::security::fs_guard::PRIVATE_DATA_DIR;
use crate::security::skill_script::snapshot_cache::{SnapshotAccount, SnapshotHome};
use tempfile::tempdir;

#[test]
fn interrupted_copy_claim_resumes_and_publishes_marker() {
    let dir = tempdir().unwrap();
    let source = tenant_user_root(dir.path(), DEFAULT_TENANT_ID, "device");
    let target = tenant_user_root(dir.path(), DEFAULT_TENANT_ID, "account");
    std::fs::create_dir_all(source.join("nested")).unwrap();
    std::fs::write(source.join("nested").join("history.json"), b"history").unwrap();
    std::fs::create_dir_all(&target).unwrap();
    std::fs::write(target.join(CLAIM_COPY_IN_PROGRESS), b"resumable\n").unwrap();

    claim_device_root_for_account(
        dir.path(),
        DEFAULT_TENANT_ID,
        "device",
        "account",
        "backend-user",
    )
    .unwrap();

    assert_eq!(
        std::fs::read(target.join("nested").join("history.json")).unwrap(),
        b"history"
    );
    assert!(target.join(CLAIMED_BY_ACCOUNT).is_file());
    assert!(!target.join(CLAIM_COPY_IN_PROGRESS).exists());
}

/// 复制认领（改名被锁时的退路）整棵复制旧根，私有目录段也不跳过：Skill 快照缓存已不在
/// user_root 里（Q-94），不需要跳过谓词。
#[test]
fn copy_claim_copies_the_whole_account_root() {
    let dir = tempdir().unwrap();
    let source = tenant_user_root(dir.path(), DEFAULT_TENANT_ID, "device-copy");
    let target = tenant_user_root(dir.path(), DEFAULT_TENANT_ID, "account-copy");
    let private_dir = source.join(PRIVATE_DATA_DIR);
    std::fs::create_dir_all(&private_dir).unwrap();
    std::fs::write(private_dir.join("keep.txt"), b"private").unwrap();
    std::fs::create_dir_all(source.join("nested")).unwrap();
    std::fs::write(source.join("nested").join("history.json"), b"history").unwrap();
    std::fs::create_dir_all(&target).unwrap();
    std::fs::write(target.join(CLAIM_COPY_IN_PROGRESS), b"resumable\n").unwrap();

    claim_device_root_for_account(
        dir.path(),
        DEFAULT_TENANT_ID,
        "device-copy",
        "account-copy",
        "user",
    )
    .unwrap();

    assert_eq!(
        std::fs::read(target.join(PRIVATE_DATA_DIR).join("keep.txt")).unwrap(),
        b"private"
    );
    assert_eq!(
        std::fs::read(target.join("nested").join("history.json")).unwrap(),
        b"history"
    );
    assert!(target.join(CLAIMED_BY_ACCOUNT).is_file());
}

/// Skill 快照缓存在本机应用目录下（Q-94），不在任何账号的 user_root 里，认领改名或复制都碰不到它。
/// 只算路径，不碰磁盘。
#[test]
fn skill_snapshot_cache_is_outside_every_user_root() {
    let root = crate::storage::data_root::current();
    let base = root.skill_snapshot_base().expect("local app dir");
    let home = SnapshotHome {
        base: Some(base.clone()),
        account: SnapshotAccount {
            tenant: DEFAULT_TENANT_ID.to_owned(),
            user: "account".to_owned(),
        },
    };
    let cache_dir = home.primary_dir().unwrap();
    assert!(cache_dir.starts_with(&base));
    let user_root = tenant_user_root(&root.config_dir, DEFAULT_TENANT_ID, "account");
    assert!(!cache_dir.starts_with(&user_root));
    assert!(!cache_dir.starts_with(root.config_dir.join(TENANTS)));
}

/// 临时目录里的认领场景：设备目录待认领，快照基目录 `<临时目录>/ss` 下设备账号与另一账号各有一份
/// 缓存根（设备那份里有一个快照和它的清单）。返回（临时目录，基目录，设备缓存根，另一账号缓存根）。
#[cfg(windows)]
fn claim_with_snapshots() -> (tempfile::TempDir, PathBuf, PathBuf, PathBuf) {
    let dir = tempdir().unwrap();
    let source = tenant_user_root(dir.path(), DEFAULT_TENANT_ID, "device");
    std::fs::create_dir_all(&source).unwrap();
    std::fs::write(source.join("history.json"), b"history").unwrap();
    let base = dir.path().join("ss");
    let home = |user: &str| SnapshotHome {
        base: Some(base.clone()),
        account: SnapshotAccount {
            tenant: DEFAULT_TENANT_ID.to_owned(),
            user: user.to_owned(),
        },
    };
    let cache = SnapshotCache::new();
    let device = cache.account_root(&home("device")).unwrap();
    let other = cache.account_root(&home("other")).unwrap();
    let scripts = device.join("0123456789ab").join("scripts");
    std::fs::create_dir_all(&scripts).unwrap();
    std::fs::write(scripts.join("a.py"), b"a").unwrap();
    std::fs::write(device.join("0123456789ab.manifest"), b"{}").unwrap();
    (dir, base, device, other)
}

#[cfg(windows)]
#[test]
fn claim_removes_the_device_snapshot_cache() {
    let (dir, base, device, other) = claim_with_snapshots();
    claim_device_root_for_account(dir.path(), "tenant-a", "device", "account", "user").unwrap();
    purge_claimed_device_snapshots(dir.path(), "device", Some(base));
    assert!(!device.exists(), "设备账号的 ss\\<u8> 整个删掉");
    assert!(other.is_dir(), "别的账号不动");
    let target = tenant_user_root(dir.path(), "tenant-a", "account");
    let moved = std::fs::read(target.join("history.json")).unwrap();
    assert_eq!(moved, b"history", "设备数据照常并入账号");
}

#[cfg(windows)]
#[test]
fn claim_succeeds_when_the_device_snapshot_cache_cannot_be_removed() {
    use std::os::windows::fs::OpenOptionsExt;
    let (dir, base, device, _other) = claim_with_snapshots();
    // 只共享读地占着快照里的文件（像别的进程开着它）：删不掉，清理报错。
    let script = device.join("0123456789ab").join("scripts").join("a.py");
    let held = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(1) // FILE_SHARE_READ
        .open(&script)
        .unwrap();
    claim_device_root_for_account(dir.path(), "tenant-a", "device", "account", "user").unwrap();
    purge_claimed_device_snapshots(dir.path(), "device", Some(base.clone()));
    let target = tenant_user_root(dir.path(), "tenant-a", "account");
    assert!(target.join(CLAIMED_BY_ACCOUNT).is_file(), "认领照样完成");
    // 删不完就留着 `.account`，下次仍能按账号找到。
    assert!(device.join(".account").is_file());
    // 下次启动再试：占用放掉后清理完成。
    drop(held);
    purge_claimed_device_snapshots(dir.path(), "device", Some(base));
    assert!(!device.exists());
}

/// 设备目录还在（未认领或旧目录删除被推迟）时不动它的快照缓存。
#[cfg(windows)]
#[test]
fn device_snapshot_cache_is_kept_while_the_device_root_exists() {
    let (dir, base, device, _other) = claim_with_snapshots();
    purge_claimed_device_snapshots(dir.path(), "device", Some(base));
    assert!(device.join("0123456789ab").is_dir());
}

#[test]
fn completed_copy_claim_ignores_locked_legacy_source() {
    let dir = tempdir().unwrap();
    let source = tenant_user_root(dir.path(), DEFAULT_TENANT_ID, "device");
    let target = tenant_user_root(dir.path(), DEFAULT_TENANT_ID, "account");
    std::fs::create_dir_all(&source).unwrap();
    std::fs::create_dir_all(&target).unwrap();
    std::fs::write(source.join("legacy"), b"legacy").unwrap();
    std::fs::write(target.join(CLAIMED_BY_ACCOUNT), b"claimed").unwrap();

    claim_device_root_for_account(
        dir.path(),
        DEFAULT_TENANT_ID,
        "device",
        "account",
        "backend-user",
    )
    .unwrap();

    assert!(source.join("legacy").is_file());
}

#[test]
fn established_account_root_is_not_merged_with_logout_device_root() {
    let dir = tempdir().unwrap();
    let source = tenant_user_root(dir.path(), DEFAULT_TENANT_ID, "device");
    let target = tenant_user_root(dir.path(), "tenant-a", "account");
    std::fs::create_dir_all(&source).unwrap();
    std::fs::create_dir_all(&target).unwrap();
    std::fs::write(
        source.join(crate::storage::db::USER_DB_FILE),
        b"device-session",
    )
    .unwrap();
    std::fs::write(
        target.join(crate::storage::db::USER_DB_FILE),
        b"account-session",
    )
    .unwrap();

    claim_device_root_for_account(dir.path(), "tenant-a", "device", "account", "backend-user")
        .unwrap();

    assert_eq!(
        std::fs::read(target.join(crate::storage::db::USER_DB_FILE)).unwrap(),
        b"account-session"
    );
    assert!(source.join(crate::storage::db::USER_DB_FILE).is_file());
    assert!(target.join(CLAIMED_BY_ACCOUNT).is_file());
}
