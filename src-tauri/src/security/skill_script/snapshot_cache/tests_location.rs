//! Windows 快照位置测试（Q-94）：账号目录的定位与短哈希碰撞、快照清单与名字碰撞、
//! storage reset 按账号清理、升级清理旧缓存根。基目录一律用临时目录注入。

use super::super::error::SkillScriptError;
use super::location::{snapshot_present_in, ACCOUNT_MANIFEST};
use super::manifest::{read_manifest, write_manifest, Manifest};
use super::tests::{hash_of, skill_source};
use super::{legacy_cache_root, SnapshotAccount, SnapshotCache, SnapshotHome};
use crate::security::fs_guard::PRIVATE_DATA_DIR;
use crate::state::AccountScopeSnapshot;
use std::path::{Path, PathBuf};

fn account(tenant: &str, user: &str) -> SnapshotAccount {
    SnapshotAccount {
        tenant: tenant.to_owned(),
        user: user.to_owned(),
    }
}

/// 基目录 `<临时目录>/ss` 下某个账号的位置。
fn home(base_dir: &Path, tenant: &str, user: &str) -> SnapshotHome {
    SnapshotHome {
        base: Some(base_dir.join("ss")),
        account: account(tenant, user),
    }
}

fn file_name(path: &Path) -> String {
    path.file_name().unwrap().to_string_lossy().into_owned()
}

#[test]
fn account_dir_is_created_once_and_reused() {
    let base_dir = tempfile::tempdir().unwrap();
    let home = home(base_dir.path(), "tenant-a", "user-a");
    let cache = SnapshotCache::new();
    let root = cache.account_root(&home).unwrap();
    assert_eq!(file_name(&root), home.account.key());
    assert_eq!(home.account.key().len(), 8);
    assert!(root.join(ACCOUNT_MANIFEST).is_file());
    assert_eq!(cache.account_root(&home).unwrap(), root);
    assert_eq!(cache.existing_account_root(&home), root);
}

#[test]
fn account_dir_taken_by_another_account_moves_to_the_next_suffix() {
    let base_dir = tempfile::tempdir().unwrap();
    let home = home(base_dir.path(), "tenant-a", "user-a");
    let primary = home.primary_dir().unwrap();
    // `<u8>` 已被另一个账号占着（短哈希碰撞）；`<u8>-1` 是个文件。
    std::fs::create_dir_all(&primary).unwrap();
    let other = serde_json::to_vec(&account("tenant-b", "user-b")).unwrap();
    std::fs::write(primary.join(ACCOUNT_MANIFEST), other).unwrap();
    let key = home.account.key();
    std::fs::write(primary.with_file_name(format!("{key}-1")), b"x").unwrap();
    let cache = SnapshotCache::new();
    let root = cache.account_root(&home).unwrap();
    assert_eq!(file_name(&root), format!("{key}-2"));
    assert_eq!(cache.existing_account_root(&home), root);
    let owner = std::fs::read(primary.join(ACCOUNT_MANIFEST)).unwrap();
    assert_eq!(
        serde_json::from_slice::<SnapshotAccount>(&owner).unwrap(),
        account("tenant-b", "user-b"),
        "别的账号的目录不动"
    );
}

#[test]
fn missing_base_dir_fails_closed() {
    let home = SnapshotHome {
        base: None,
        account: account("tenant-a", "user-a"),
    };
    let cache = SnapshotCache::new();
    assert!(matches!(
        cache.account_root(&home),
        Err(SkillScriptError::Execution)
    ));
    assert_eq!(cache.purge_account(&home).unwrap(), 0);
}

#[test]
fn snapshot_manifest_records_the_full_hash_and_account() {
    let (_source_dir, source, hash) = skill_source();
    let base_dir = tempfile::tempdir().unwrap();
    let home = home(base_dir.path(), "tenant-a", "user-a");
    let cache = SnapshotCache::new();
    let root = cache.account_root(&home).unwrap();
    let lease = cache.acquire(&root, &source, &hash).unwrap();
    assert_eq!(file_name(lease.root()), hash[..12]);
    let manifest = read_manifest(&root, &hash[..12]).unwrap();
    assert_eq!(manifest.dir_hash, hash);
    assert_eq!(manifest.account.as_ref(), Some(&home.account));
}

/// 在 `<h12>` 下放一份清单对不上的快照，返回缓存根。
fn occupied_slot(home: &SnapshotHome, cache: &SnapshotCache, manifest: Manifest) -> PathBuf {
    let root = cache.account_root(home).unwrap();
    let name = manifest.dir_hash[..12].to_owned();
    std::fs::create_dir_all(root.join(&name)).unwrap();
    std::fs::write(root.join(&name).join("other.txt"), b"x").unwrap();
    write_manifest(&root, &name, &manifest).unwrap();
    root
}

#[test]
fn foreign_manifest_is_a_miss_and_the_snapshot_is_built_under_a_suffix() {
    let (_source_dir, source, hash) = skill_source();
    let mut other_hash = hash[..12].to_owned();
    other_hash.push_str(&"0".repeat(52));
    for (dir_hash, owner) in [
        (other_hash, account("tenant-a", "user-a")),
        (hash.clone(), account("tenant-b", "user-b")),
    ] {
        let base_dir = tempfile::tempdir().unwrap();
        let home = home(base_dir.path(), "tenant-a", "user-a");
        let cache = SnapshotCache::new();
        let manifest = Manifest {
            dir_hash,
            account: Some(owner),
        };
        let root = occupied_slot(&home, &cache, manifest);
        let lease = cache.acquire(&root, &source, &hash).unwrap();
        assert_eq!(file_name(lease.root()), format!("{}-1", &hash[..12]));
        assert_eq!(hash_of(lease.root()), hash);
        assert!(
            root.join(&hash[..12]).join("other.txt").is_file(),
            "被占的目录不动"
        );
        let manifest = read_manifest(&root, &format!("{}-1", &hash[..12])).unwrap();
        assert!(manifest.matches(&hash, Some(&home.account)));
    }
}

#[test]
fn snapshot_dir_without_manifest_is_rebuilt_in_place() {
    let (_source_dir, source, hash) = skill_source();
    let base_dir = tempfile::tempdir().unwrap();
    let home = home(base_dir.path(), "tenant-a", "user-a");
    let cache = SnapshotCache::new();
    let root = cache.account_root(&home).unwrap();
    std::fs::create_dir_all(root.join(&hash[..12])).unwrap();
    std::fs::write(root.join(&hash[..12]).join("junk.txt"), b"x").unwrap();
    let lease = cache.acquire(&root, &source, &hash).unwrap();
    assert_eq!(file_name(lease.root()), hash[..12]);
    assert!(!lease.root().join("junk.txt").exists());
    assert_eq!(cache.stats(), (1, 1), "没清单不接管，删掉重建");
    assert!(read_manifest(&root, &hash[..12]).is_some());
}

#[test]
fn purge_account_releases_locks_then_removes_only_that_account() {
    let (_source_dir, source, hash) = skill_source();
    let base_dir = tempfile::tempdir().unwrap();
    let home_a = home(base_dir.path(), "tenant-a", "user-a");
    let home_b = home(base_dir.path(), "tenant-b", "user-b");
    let cache = SnapshotCache::new();
    let root_b = cache.account_root(&home_b).unwrap();
    let root_a = cache.account_root(&home_a).unwrap();
    let lease = cache.acquire(&root_a, &source, &hash).unwrap();
    assert!(cache.purge_account(&home_a).is_err(), "还在运行的租约占着");
    assert!(
        root_a.join(ACCOUNT_MANIFEST).is_file(),
        "删不完就留着 .account"
    );
    assert_eq!(hash_of(lease.root()), hash);
    drop(lease);
    assert_eq!(cache.purge_account(&home_a).unwrap(), 1);
    assert!(!root_a.exists(), "快照、清单、.account 与账号目录都删掉");
    assert!(root_b.join(ACCOUNT_MANIFEST).is_file(), "别的账号不动");
    assert_eq!(cache.purge_account(&home_a).unwrap(), 0);
    let lease = cache.acquire(&cache.account_root(&home_a).unwrap(), &source, &hash);
    assert_eq!(hash_of(lease.unwrap().root()), hash, "清理后再用会重建");
}

/// 物理租户键 / 用户键为 `tenant` / `user` 的账号作用域（user_root 不参与快照定位）。
fn scope(tenant: &str, user: &str) -> AccountScopeSnapshot {
    AccountScopeSnapshot {
        auth_tenant_id: tenant.into(),
        tenant_id: tenant.into(),
        principal_key: format!("p2_{user}"),
        storage_tenant_key: tenant.into(),
        storage_user_key: user.into(),
        hash_version: 2,
        user_id: user.into(),
        user_hash: user.into(),
        user_root: PathBuf::from("unused-user-root"),
    }
}

#[test]
fn reset_preview_reports_the_snapshot_cache_of_this_account_only() {
    let base_dir = tempfile::tempdir().unwrap();
    let base = || Some(base_dir.path().join("ss"));
    let (domain, scope_a) = (super::SNAPSHOT_CACHE_DOMAIN_ID, scope("tenant-a", "user-a"));
    assert!(!snapshot_present_in(domain, &scope_a, base), "基目录还没有");
    assert!(!base_dir.path().join("ss").exists(), "预览不建目录");
    let cache = SnapshotCache::new();
    let home_b = home(base_dir.path(), "tenant-b", "user-b");
    cache.account_root(&home_b).unwrap();
    assert!(
        !snapshot_present_in(domain, &scope_a, base),
        "别的账号的不算"
    );
    let home_a = home(base_dir.path(), "tenant-a", "user-a");
    cache.account_root(&home_a).unwrap();
    assert!(snapshot_present_in(domain, &scope_a, base));
    assert!(home_a.has_account_dir());
    assert!(
        !snapshot_present_in("user.conversations", &scope_a, || unreachable!()),
        "其余域不查快照基目录"
    );
    assert!(
        !snapshot_present_in(domain, &scope_a, || None),
        "基目录取不到"
    );
    assert_eq!(cache.purge_account(&home_a).unwrap(), 1);
    assert!(
        !snapshot_present_in(domain, &scope_a, base),
        "reset 清理后不在"
    );
    assert!(home_b.has_account_dir());
}

#[test]
fn purge_legacy_releases_the_old_root_then_removes_it() {
    let (_source_dir, source, hash) = skill_source();
    let user_dir = tempfile::tempdir().unwrap();
    let user_root = user_dir.path();
    let legacy = legacy_cache_root(user_root);
    let old_snapshot = legacy.join(&hash[..32]);
    let old_build = legacy.join(format!(".building-{}-{}", &hash[..16], "0".repeat(32)));
    for dir in [&old_snapshot, &old_build] {
        std::fs::create_dir_all(dir.join("scripts")).unwrap();
        std::fs::write(dir.join("scripts").join("a.py"), b"print('a')").unwrap();
    }
    let sibling = user_root.join(PRIVATE_DATA_DIR).join("keep.txt");
    std::fs::write(&sibling, b"x").unwrap();
    let cache = SnapshotCache::new();
    // 本进程还绑着旧根、锁着其中的快照（升级前的运行留下的）。
    drop(cache.acquire(&legacy, &source, &hash).unwrap());
    assert!(cache.purge_legacy(user_root).unwrap());
    assert!(!legacy.exists());
    assert!(sibling.is_file(), "私有目录里别的东西不动");
    assert!(!cache.purge_legacy(user_root).unwrap());
}

#[test]
fn purge_legacy_without_an_old_root_does_nothing() {
    let user_dir = tempfile::tempdir().unwrap();
    let cache = SnapshotCache::new();
    assert!(!cache.purge_legacy(user_dir.path()).unwrap());
    assert!(!user_dir.path().join(PRIVATE_DATA_DIR).exists(), "不建目录");
}

#[test]
fn purge_legacy_keeps_a_root_with_unknown_entries() {
    let user_dir = tempfile::tempdir().unwrap();
    let legacy = legacy_cache_root(user_dir.path());
    std::fs::create_dir_all(legacy.join("0123456789abcdef0123456789abcdef")).unwrap();
    std::fs::write(legacy.join("notes.txt"), b"x").unwrap();
    let cache = SnapshotCache::new();
    assert!(cache.purge_legacy(user_dir.path()).is_err());
    assert!(legacy.join("notes.txt").is_file(), "不认识的东西留着");
    assert!(!legacy.join("0123456789abcdef0123456789abcdef").exists());
}
