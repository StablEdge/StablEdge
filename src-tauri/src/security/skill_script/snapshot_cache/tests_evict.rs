//! Windows 快照缓存测试：LRU 淘汰、在用不淘汰、并发去重、半成品清理、精确删除。

use super::evict::remove_entry_dir;
use super::naming::build_dir_name;
use super::tests::{hash_of, skill_source, skill_source_with};
use super::tests_windows::fixture;
use super::SnapshotCache;
use crate::security::path_norm::to_verbatim;
use std::path::PathBuf;
use std::sync::{Arc, Barrier};

#[test]
fn eviction_releases_locks_and_deletes_idle_snapshots() {
    let (_a_dir, source_a, hash_a) = skill_source_with(b"a");
    let (_b_dir, source_b, hash_b) = skill_source_with(b"b");
    let fx = fixture();
    let cache = SnapshotCache::with_limits(1, usize::MAX);
    let root_a = cache
        .acquire(&fx.cache_root, &source_a, &hash_a)
        .unwrap()
        .root()
        .to_path_buf();
    let lease_b = cache.acquire(&fx.cache_root, &source_b, &hash_b).unwrap();
    assert!(!root_a.exists(), "空闲快照超限即淘汰");
    assert_eq!(hash_of(lease_b.root()), hash_b, "刚取到的不淘汰");
}

#[test]
fn in_use_snapshots_are_not_evicted() {
    let (_a_dir, source_a, hash_a) = skill_source_with(b"a");
    let (_b_dir, source_b, hash_b) = skill_source_with(b"b");
    let (_c_dir, source_c, hash_c) = skill_source_with(b"c");
    let fx = fixture();
    let cache = SnapshotCache::with_limits(1, 1);
    let lease_a = cache.acquire(&fx.cache_root, &source_a, &hash_a).unwrap();
    let lease_b = cache.acquire(&fx.cache_root, &source_b, &hash_b).unwrap();
    assert_eq!(hash_of(lease_a.root()), hash_a, "在用的快照不淘汰");
    let root_a = lease_a.root().to_path_buf();
    drop(lease_a);
    let _lease_c = cache.acquire(&fx.cache_root, &source_c, &hash_c).unwrap();
    assert!(!root_a.exists(), "用完之后才淘汰");
    assert_eq!(hash_of(lease_b.root()), hash_b);
}

#[test]
fn concurrent_acquire_builds_once() {
    let (_source_dir, source, hash) = skill_source();
    let fx = fixture();
    let cache = Arc::new(SnapshotCache::new());
    let barrier = Arc::new(Barrier::new(8));
    let workers: Vec<_> = (0..8)
        .map(|_| {
            let (cache, barrier) = (Arc::clone(&cache), Arc::clone(&barrier));
            let (root, source, hash) = (fx.cache_root.clone(), source.clone(), hash.clone());
            std::thread::spawn(move || {
                barrier.wait();
                let lease = cache.acquire(&root, &source, &hash).unwrap();
                lease.root().to_path_buf()
            })
        })
        .collect();
    let roots: Vec<PathBuf> = workers.into_iter().map(|w| w.join().unwrap()).collect();
    assert!(roots.windows(2).all(|pair| pair[0] == pair[1]));
    assert_eq!(cache.stats().0, 1, "同一 dir_hash 并发只建一次");
}

#[test]
fn startup_removes_only_partial_build_dirs() {
    let (_source_dir, source, hash) = skill_source();
    let fx = fixture();
    std::fs::create_dir_all(&fx.cache_root).unwrap();
    let partial = fx.cache_root.join(build_dir_name(&"a".repeat(12)));
    let foreign = fx.cache_root.join(".building-not-ours");
    let other = fx.cache_root.join("notes");
    let sibling = fx.cache_root.parent().unwrap().join(".building-sibling");
    for dir in [&partial, &foreign, &other, &sibling] {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(dir.join("keep.txt"), b"x").unwrap();
    }
    let cache = SnapshotCache::new();
    cache.acquire(&fx.cache_root, &source, &hash).unwrap();
    assert!(!partial.exists(), "崩溃留下的构建目录被清理");
    for dir in [&foreign, &other, &sibling] {
        assert!(dir.join("keep.txt").is_file(), "{}", dir.display());
    }
}

#[test]
fn release_root_drops_every_lock_so_the_cache_root_can_be_deleted() {
    let (_source_dir, source, hash) = skill_source();
    let fx = fixture();
    let cache = SnapshotCache::new();
    let root = cache
        .acquire(&fx.cache_root, &source, &hash)
        .unwrap()
        .root()
        .to_path_buf();
    let locked_file = root.join("SKILL.md");
    assert!(
        std::fs::remove_file(&locked_file).is_err(),
        "持有期间删不掉"
    );
    cache.release_root(&fx.cache_root);
    std::fs::remove_dir_all(&fx.cache_root).unwrap();
    assert!(!fx.cache_root.exists());
    let lease = cache.acquire(&fx.cache_root, &source, &hash).unwrap();
    assert_eq!(cache.stats().0, 2, "释放后再用会重新绑定并重建");
    assert_eq!(hash_of(lease.root()), hash);
}

#[test]
fn deep_paths_over_max_path_can_be_built_locked_and_evicted() {
    let source_dir = tempfile::tempdir().unwrap();
    // 源目录本身也超过 MAX_PATH，只能经 `\\?\` 路径建出来。
    let base = to_verbatim(&source_dir.path().join("deep")).unwrap();
    let mut deep = base.clone();
    for index in 0..6 {
        deep.push(format!("segment-{index}-{}", "d".repeat(40)));
    }
    std::fs::create_dir_all(&deep).unwrap();
    std::fs::write(base.join("SKILL.md"), b"---\nname: deep\n---\n").unwrap();
    std::fs::write(deep.join("deep-script.py"), b"print('deep')").unwrap();
    let rel = deep.strip_prefix(&base).unwrap().join("deep-script.py");
    let source = base.canonicalize().unwrap();
    let hash = hash_of(&source);

    let (_b_dir, source_b, hash_b) = skill_source_with(b"b");
    let fx = fixture();
    let cache = SnapshotCache::with_limits(1, usize::MAX);
    let lease = cache.acquire(&fx.cache_root, &source, &hash).unwrap();
    let file = lease.root().join(&rel);
    let plain = crate::security::path_norm::external_string(&file);
    assert!(
        plain.len() > 260,
        "快照内路径超过 MAX_PATH：{}",
        plain.len()
    );
    assert_eq!(std::fs::read(&file).unwrap(), b"print('deep')");
    assert!(std::fs::write(&file, b"evil").is_err(), "深层文件也被锁住");
    assert!(std::fs::remove_file(&file).is_err());
    assert_eq!(hash_of(lease.root()), hash);
    let root = lease.root().to_path_buf();
    assert!(cache.finish(&fx.cache_root, lease));

    let _lease_b = cache.acquire(&fx.cache_root, &source_b, &hash_b).unwrap();
    assert!(!root.exists(), "深层快照可以被淘汰删除");
}

#[test]
fn remove_entry_dir_never_leaves_the_cache_root() {
    let fx = fixture();
    std::fs::create_dir_all(&fx.cache_root).unwrap();
    let parent = fx.cache_root.parent().unwrap();
    let outside = parent.join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(outside.join("keep.txt"), b"x").unwrap();
    let hex = "0123456789ab";
    let absolute = outside.to_string_lossy().into_owned();
    let traversal = format!("..\\{hex}");
    for name in [
        "",
        "..",
        "..\\outside",
        "../outside",
        "outside",
        absolute.as_str(),
        traversal.as_str(),
        "0123456789AB",
        "0123456789ab-0",
        "0123456789ab-16",
    ] {
        assert!(remove_entry_dir(&fx.cache_root, name).is_err(), "{name}");
    }
    std::fs::write(fx.cache_root.join(hex), b"file").unwrap();
    assert!(
        remove_entry_dir(&fx.cache_root, hex).is_err(),
        "普通文件不删"
    );
    assert!(fx.cache_root.join(hex).is_file());
    let link_name = "fedcba987654";
    if std::os::windows::fs::symlink_dir(&outside, fx.cache_root.join(link_name)).is_ok() {
        assert!(
            remove_entry_dir(&fx.cache_root, link_name).is_err(),
            "链接不跟随"
        );
    }
    assert!(outside.join("keep.txt").is_file());
    let real = "000000000000-1";
    std::fs::create_dir_all(fx.cache_root.join(real).join("sub")).unwrap();
    remove_entry_dir(&fx.cache_root, real).unwrap();
    assert!(!fx.cache_root.join(real).exists());
}
