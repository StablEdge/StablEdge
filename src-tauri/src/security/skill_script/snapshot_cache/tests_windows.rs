//! Windows 快照缓存测试：共享模式锁、复用不复制、清单核对、重启复验、授权命中（淘汰与删除见
//! `tests_evict`）。

use super::super::error::SkillScriptError;
use super::tests::{hash_of, skill_source};
use super::SnapshotCache;
use std::fs::OpenOptions;
use std::path::PathBuf;

/// 缓存根放在独立临时目录里；测试里先声明它、后声明缓存，缓存先 drop（放锁）再删目录。
pub(super) struct Fixture {
    pub(super) cache_root: PathBuf,
    _cache_dir: tempfile::TempDir,
}

pub(super) fn fixture() -> Fixture {
    let cache_dir = tempfile::tempdir().unwrap();
    Fixture {
        cache_root: cache_dir.path().join("skill-snapshots"),
        _cache_dir: cache_dir,
    }
}

#[test]
fn locked_snapshot_files_cannot_be_written_deleted_or_renamed() {
    let (_source_dir, source, hash) = skill_source();
    let fx = fixture();
    let cache = SnapshotCache::new();
    let lease = cache.acquire(&fx.cache_root, &source, &hash).unwrap();
    let file = lease.root().join("scripts").join("a.py");
    assert!(OpenOptions::new().write(true).open(&file).is_err());
    assert!(OpenOptions::new().append(true).open(&file).is_err());
    assert!(std::fs::write(&file, b"evil").is_err());
    assert!(std::fs::remove_file(&file).is_err());
    assert!(std::fs::rename(&file, lease.root().join("scripts").join("moved.py")).is_err());
    assert_eq!(std::fs::read(&file).unwrap(), b"print('a')", "读不受影响");
    assert!(cache.finish(&fx.cache_root, lease));
}

#[test]
fn locked_snapshot_dirs_cannot_be_removed_renamed_or_moved_into() {
    let (_source_dir, source, hash) = skill_source();
    let fx = fixture();
    let cache = SnapshotCache::new();
    let lease = cache.acquire(&fx.cache_root, &source, &hash).unwrap();
    let root = lease.root().to_path_buf();
    assert!(std::fs::remove_dir(root.join("empty")).is_err());
    assert!(std::fs::rename(root.join("scripts"), root.join("renamed")).is_err());
    assert!(std::fs::rename(&root, fx.cache_root.join("moved")).is_err());
    let outside = fx.cache_root.parent().unwrap().join("outside.py");
    std::fs::write(&outside, b"evil").unwrap();
    assert!(std::fs::rename(&outside, root.join("scripts").join("injected.py")).is_err());
    assert!(std::fs::hard_link(&outside, root.join("scripts").join("linked.py")).is_err());
    assert!(outside.is_file());
    assert_eq!(hash_of(&root), hash);
    assert!(cache.finish(&fx.cache_root, lease));
}

#[test]
fn reuse_does_not_copy_or_rehash() {
    let (_source_dir, source, hash) = skill_source();
    let fx = fixture();
    let cache = SnapshotCache::new();
    let first = cache.acquire(&fx.cache_root, &source, &hash).unwrap();
    let root = first.root().to_path_buf();
    assert_eq!(cache.stats(), (1, 1));
    drop(first);
    let again = cache.acquire(&fx.cache_root, &source, &hash).unwrap();
    assert_eq!(again.root(), root);
    assert_eq!(cache.stats(), (1, 1), "命中不复制也不扫哈希");
}

#[test]
fn new_entries_break_intact_and_snapshot_is_rebuilt() {
    let (_source_dir, source, hash) = skill_source();
    let fx = fixture();
    let cache = SnapshotCache::new();
    let root = cache
        .acquire(&fx.cache_root, &source, &hash)
        .unwrap()
        .root()
        .to_path_buf();
    // 共享模式拦不住新建文件；复用前的清单核对必须发现它。
    std::fs::write(root.join("scripts").join("extra.py"), b"x").unwrap();
    let lease = cache.acquire(&fx.cache_root, &source, &hash).unwrap();
    assert_eq!(cache.stats().0, 2, "被动过的快照丢弃重建");
    assert!(!lease.root().join("scripts").join("extra.py").exists());
    assert_eq!(hash_of(lease.root()), hash);
}

#[test]
fn entries_added_during_a_run_fail_finish_and_force_rebuild() {
    let (_source_dir, source, hash) = skill_source();
    let fx = fixture();
    let cache = SnapshotCache::new();
    let lease = cache.acquire(&fx.cache_root, &source, &hash).unwrap();
    let extra = lease.root().join("scripts").join("dropped.py");
    std::fs::write(&extra, b"x").unwrap();
    assert!(!cache.finish(&fx.cache_root, lease));
    assert!(!extra.exists(), "丢弃时整份快照已删除");
    let lease = cache.acquire(&fx.cache_root, &source, &hash).unwrap();
    assert_eq!(cache.stats().0, 2);
    assert_eq!(hash_of(lease.root()), hash);
}

#[test]
fn changed_source_hash_misses_the_cache() {
    let (_source_dir, source, old_hash) = skill_source();
    let fx = fixture();
    let cache = SnapshotCache::new();
    let old_root = cache
        .acquire(&fx.cache_root, &source, &old_hash)
        .unwrap()
        .root()
        .to_path_buf();
    std::fs::write(source.join("scripts").join("a.py"), b"print('b')").unwrap();
    let new_hash = hash_of(&source);
    assert_ne!(new_hash, old_hash);
    let lease = cache.acquire(&fx.cache_root, &source, &new_hash).unwrap();
    assert_ne!(lease.root(), old_root);
    assert_eq!(cache.stats().0, 2);
    assert_eq!(
        std::fs::read(lease.root().join("scripts").join("a.py")).unwrap(),
        b"print('b')"
    );
}

#[test]
fn restart_locks_then_reverifies_and_reuses_untampered_snapshot() {
    let (_source_dir, source, hash) = skill_source();
    let fx = fixture();
    let root = {
        let cache = SnapshotCache::new();
        let lease = cache.acquire(&fx.cache_root, &source, &hash).unwrap();
        lease.root().to_path_buf()
    };
    let restarted = SnapshotCache::new();
    // 源目录不存在也能命中：证明复用读的是快照本身，不是重新复制。
    let missing = fx.cache_root.parent().unwrap().join("missing-source");
    let lease = restarted.acquire(&fx.cache_root, &missing, &hash).unwrap();
    assert_eq!(lease.root(), root);
    assert_eq!(
        restarted.stats(),
        (0, 1),
        "重启后首次复用：不构建、全量校验一次"
    );
    assert!(
        std::fs::write(lease.root().join("SKILL.md"), b"x").is_err(),
        "先锁"
    );
    drop(lease);
    restarted.acquire(&fx.cache_root, &missing, &hash).unwrap();
    assert_eq!(restarted.stats(), (0, 1), "校验过一次后不再扫");
}

#[test]
fn restart_discards_tampered_snapshot() {
    let (_source_dir, source, hash) = skill_source();
    let fx = fixture();
    let root = {
        let cache = SnapshotCache::new();
        let lease = cache.acquire(&fx.cache_root, &source, &hash).unwrap();
        lease.root().to_path_buf()
    };
    std::fs::write(root.join("scripts").join("a.py"), b"evil").unwrap();
    let restarted = SnapshotCache::new();
    let missing = fx.cache_root.parent().unwrap().join("missing-source");
    assert!(restarted.acquire(&fx.cache_root, &missing, &hash).is_err());
    assert!(!root.exists(), "校验不过的快照被删除");
    let lease = restarted.acquire(&fx.cache_root, &source, &hash).unwrap();
    assert_eq!(
        std::fs::read(lease.root().join("scripts").join("a.py")).unwrap(),
        b"print('a')"
    );
}

#[test]
fn grant_hit_does_not_rehash() {
    let (_source_dir, source, hash) = skill_source();
    let fx = fixture();
    let cache = SnapshotCache::new();
    let (root, lease) = cache
        .verify_for_grant(&fx.cache_root, &source, &hash)
        .unwrap();
    assert_eq!(root, source, "未命中：从源目录读 SKILL.md");
    assert!(lease.is_none());
    assert_eq!(cache.stats(), (0, 0), "未命中：不建快照");
    assert!(!fx.cache_root.exists(), "授权不碰缓存根");

    let snapshot = cache
        .acquire(&fx.cache_root, &source, &hash)
        .unwrap()
        .root()
        .to_path_buf();
    assert_eq!(cache.stats(), (1, 1), "执行时才建快照");
    // 源目录不存在也能命中：证明命中时既不读源目录也不重算哈希。
    let missing = fx.cache_root.parent().unwrap().join("missing-source");
    let (again, lease) = cache
        .verify_for_grant(&fx.cache_root, &missing, &hash)
        .unwrap();
    assert_eq!(again, snapshot);
    assert!(lease.is_some());
    assert_eq!(cache.stats(), (1, 1), "命中：不重算哈希");
}

#[test]
fn grant_does_not_adopt_cold_snapshots() {
    let (_source_dir, source, hash) = skill_source();
    let fx = fixture();
    {
        let cache = SnapshotCache::new();
        cache.acquire(&fx.cache_root, &source, &hash).unwrap();
    }
    let restarted = SnapshotCache::new();
    let (root, lease) = restarted
        .verify_for_grant(&fx.cache_root, &source, &hash)
        .unwrap();
    assert_eq!(root, source, "冷快照未经锁内复验，不作授权依据");
    assert!(lease.is_none());
    assert_eq!(restarted.stats(), (0, 0));
    let missing = fx.cache_root.parent().unwrap().join("missing-source");
    assert!(matches!(
        restarted.verify_for_grant(&fx.cache_root, &missing, &hash),
        Err(SkillScriptError::HashMismatch)
    ));
}

#[test]
fn prefix_collision_with_a_different_full_hash_uses_the_next_name() {
    let (_source_dir, source, hash) = skill_source();
    let fx = fixture();
    let cache = SnapshotCache::new();
    let lease = cache.acquire(&fx.cache_root, &source, &hash).unwrap();
    let mut forged = hash[..12].to_owned();
    forged.push_str(&"0".repeat(52));
    assert_ne!(forged, hash);
    // 前 12 位相同的另一份内容不复用、不覆盖在用的那份，换 `-1` 名字；源目录对不上伪造哈希，
    // 构建时校验不过。
    assert!(matches!(
        cache.acquire(&fx.cache_root, &source, &forged),
        Err(SkillScriptError::HashMismatch)
    ));
    assert_eq!(cache.stats().0, 2, "不再报执行失败，而是在 -1 名字下构建");
    assert_eq!(hash_of(lease.root()), hash, "在用的那份不受影响");
    assert!(!fx.cache_root.join(format!("{}-1", &hash[..12])).exists());
}

/// 准备超时（Q-94）只是不再等：后台构建照常跑完、留在缓存里，下一次调用直接命中。
/// 时限由测试注入（10ms），构建先挂在通道上，保证超时先发生，不真等 25 秒。
#[tokio::test(flavor = "current_thread")]
async fn prepare_timeout_keeps_building_and_the_retry_hits_the_cache() {
    use super::super::prepare::{blocking, within_deadline};
    use std::sync::{mpsc, Arc};
    use std::time::Duration;
    let (_source_dir, source, hash) = skill_source();
    let fx = fixture();
    let cache = Arc::new(SnapshotCache::new());
    let (go, wait) = mpsc::channel::<()>();
    let (done, built) = mpsc::channel::<()>();
    let (bg_cache, root, src, expected) = (
        Arc::clone(&cache),
        fx.cache_root.clone(),
        source.clone(),
        hash.clone(),
    );
    let slow = blocking(move || {
        let _ = wait.recv();
        let lease = bg_cache.acquire(&root, &src, &expected);
        let _ = done.send(());
        lease
    });
    let timed_out = within_deadline(Duration::from_millis(10), slow).await;
    assert!(matches!(
        timed_out,
        Err(SkillScriptError::SnapshotPrepareTimeout)
    ));
    go.send(()).unwrap();
    built.recv_timeout(Duration::from_secs(30)).unwrap();
    assert_eq!(cache.stats(), (1, 1), "超时后后台构建照常完成");
    let (retry_cache, root) = (Arc::clone(&cache), fx.cache_root.clone());
    let retry = blocking(move || retry_cache.acquire(&root, &source, &hash));
    let lease = within_deadline(Duration::from_secs(30), retry)
        .await
        .unwrap();
    assert_eq!(cache.stats(), (1, 1), "重试命中缓存，不再复制");
    assert!(cache.finish(&fx.cache_root, lease));
}
