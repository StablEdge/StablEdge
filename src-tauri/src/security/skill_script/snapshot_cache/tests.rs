//! 跨平台快照测试：复制口径、上限、哈希比对（Windows 加锁行为见 `tests_windows`）。

use super::super::error::SkillScriptError;
use super::build::{
    check_path_len, copy_tree_hashed, SnapshotLimits, MAX_PATH_COMPONENT_UNITS,
    MAX_SNAPSHOT_PATH_UNITS,
};
use super::{legacy_cache_root, SnapshotCache};
use crate::commands::skills::db::compute_dir_hash;
use crate::security::fs_guard::FileSecurityGuard;
use crate::security::skill_install::StagingLimits;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

/// 测试用 Skill 源目录：（临时目录守卫，canonical 源目录，目录哈希）。
pub(super) fn skill_source_with(script: &[u8]) -> (tempfile::TempDir, PathBuf, String) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("demo");
    std::fs::create_dir_all(root.join("scripts").join("nested")).unwrap();
    std::fs::create_dir_all(root.join("empty")).unwrap();
    std::fs::write(root.join("SKILL.md"), b"---\nname: demo\n---\n").unwrap();
    std::fs::write(root.join("scripts").join("a.py"), script).unwrap();
    std::fs::write(root.join("scripts").join("nested").join("b.sh"), b"echo b").unwrap();
    std::fs::write(root.join("scripts-z.txt"), b"z").unwrap();
    let source = root.canonicalize().unwrap();
    let hash = hash_of(&source);
    (dir, source, hash)
}

pub(super) fn skill_source() -> (tempfile::TempDir, PathBuf, String) {
    skill_source_with(b"print('a')")
}

pub(super) fn hash_of(path: &Path) -> String {
    compute_dir_hash(&path.to_string_lossy())
}

fn tiny(max_files: usize, max_single_file_bytes: u64, max_total_bytes: u64) -> SnapshotLimits {
    SnapshotLimits {
        max_files,
        max_single_file_bytes,
        max_total_bytes,
        max_path_units: MAX_SNAPSHOT_PATH_UNITS,
    }
}

fn utf16_len(path: &Path) -> usize {
    path.to_string_lossy().encode_utf16().count()
}

#[test]
fn snapshot_hash_matches_compute_dir_hash_of_source_and_snapshot() {
    let (_guard, source, hash) = skill_source();
    let dest = tempfile::tempdir().unwrap();
    let copied = copy_tree_hashed(&source, dest.path(), SnapshotLimits::SKILL).unwrap();
    assert_eq!(copied, hash);
    assert_eq!(hash_of(dest.path()), hash);
    assert!(dest.path().join("empty").is_dir(), "空目录也要复制");
}

#[test]
fn snapshot_copies_nested_files() {
    let (_guard, source, hash) = skill_source();
    let cache_dir = tempfile::tempdir().unwrap();
    let cache = SnapshotCache::new();
    let lease = cache
        .acquire(&cache_dir.path().join("cache"), &source, &hash)
        .unwrap();
    assert_eq!(
        std::fs::read(lease.root().join("scripts").join("nested").join("b.sh")).unwrap(),
        b"echo b"
    );
    assert_eq!(hash_of(lease.root()), hash, "运行用的快照与源目录同哈希");
}

#[test]
fn snapshot_rejects_trees_over_the_limits() {
    let (_guard, source, hash) = skill_source();
    // 源目录共 4 个文件、3 个目录，最大文件（SKILL.md）19 字节，合计 36 字节。
    let exact = tempfile::tempdir().unwrap();
    assert_eq!(
        copy_tree_hashed(&source, exact.path(), tiny(4, 19, 36)).unwrap(),
        hash,
        "恰好等于上限放行"
    );
    for limits in [tiny(3, 19, 36), tiny(4, 18, 36), tiny(4, 19, 35)] {
        let dest = tempfile::tempdir().unwrap();
        assert!(
            matches!(
                copy_tree_hashed(&source, dest.path(), limits),
                Err(SkillScriptError::SnapshotTooLarge)
            ),
            "{limits:?}"
        );
    }
}

#[test]
fn snapshot_limits_match_skill_install_limits() {
    let install = StagingLimits::LOCAL_INSTALL;
    assert_eq!(SnapshotLimits::SKILL.max_files, install.max_files);
    assert_eq!(SnapshotLimits::SKILL.max_files, 50_000);
    assert_eq!(
        SnapshotLimits::SKILL.max_single_file_bytes,
        install.max_single_file_bytes
    );
    assert_eq!(
        SnapshotLimits::SKILL.max_single_file_bytes,
        128 * 1024 * 1024
    );
    assert_eq!(
        SnapshotLimits::SKILL.max_total_bytes,
        install.max_expanded_bytes
    );
    assert_eq!(SnapshotLimits::SKILL.max_total_bytes, 1024 * 1024 * 1024);
    assert_eq!(
        SnapshotLimits::SKILL.max_path_units,
        MAX_SNAPSHOT_PATH_UNITS
    );
    assert_eq!(MAX_SNAPSHOT_PATH_UNITS, 32_000);
    assert_eq!(MAX_PATH_COMPONENT_UNITS, 255);
}

#[test]
fn snapshot_rejects_paths_over_the_path_limit_with_its_own_error() {
    let (_guard, source, hash) = skill_source();
    // 源目录里最长的相对路径是 scripts/nested/b.sh。
    let deepest = |dest: &Path| utf16_len(&dest.join("scripts").join("nested").join("b.sh"));
    let exact = tempfile::tempdir().unwrap();
    let at_limit = SnapshotLimits {
        max_path_units: deepest(exact.path()),
        ..SnapshotLimits::SKILL
    };
    assert_eq!(
        copy_tree_hashed(&source, exact.path(), at_limit).unwrap(),
        hash,
        "恰好等于上限放行"
    );
    let over = tempfile::tempdir().unwrap();
    let below = SnapshotLimits {
        max_path_units: deepest(over.path()) - 1,
        ..SnapshotLimits::SKILL
    };
    assert!(matches!(
        copy_tree_hashed(&source, over.path(), below),
        Err(SkillScriptError::SnapshotPathTooLong)
    ));
}

#[test]
fn path_length_check_covers_whole_path_and_single_component() {
    let max = MAX_SNAPSHOT_PATH_UNITS;
    let short = OsStr::new("n");
    assert!(check_path_len(Path::new(&"p".repeat(max)), short, max).is_ok());
    assert!(matches!(
        check_path_len(Path::new(&"p".repeat(max + 1)), short, max),
        Err(SkillScriptError::SnapshotPathTooLong)
    ));
    let component = "n".repeat(MAX_PATH_COMPONENT_UNITS);
    assert!(check_path_len(Path::new("a"), OsStr::new(&component), max).is_ok());
    let component = "n".repeat(MAX_PATH_COMPONENT_UNITS + 1);
    assert!(matches!(
        check_path_len(Path::new("a"), OsStr::new(&component), max),
        Err(SkillScriptError::SnapshotPathTooLong)
    ));
}

#[test]
fn mismatched_hash_is_rejected_and_leaves_no_partial_dir() {
    let (_guard, source, hash) = skill_source();
    let cache_dir = tempfile::tempdir().unwrap();
    let cache_root = cache_dir.path().join("cache");
    let cache = SnapshotCache::new();
    let wrong = "0".repeat(64);
    let upper = hash.to_uppercase();
    assert_ne!(wrong, hash);
    for expected in [wrong.as_str(), "not-a-hash", upper.as_str()] {
        assert!(matches!(
            cache.acquire(&cache_root, &source, expected),
            Err(SkillScriptError::HashMismatch)
        ));
    }
    let leftovers = std::fs::read_dir(&cache_root)
        .map(|entries| entries.count())
        .unwrap_or(0);
    assert_eq!(leftovers, 0, "校验失败不留半成品");
}

#[test]
fn grant_verification_checks_the_dir_hash() {
    let (_guard, source, hash) = skill_source();
    let cache_dir = tempfile::tempdir().unwrap();
    let cache_root = cache_dir.path().join("cache");
    let cache = SnapshotCache::new();
    let (root, lease) = cache.verify_for_grant(&cache_root, &source, &hash).unwrap();
    assert_eq!(root, source, "未命中：对源目录现算哈希");
    assert!(lease.is_none());
    assert!(!cache_root.exists(), "授权未命中不建快照");
    for expected in ["f".repeat(64), "not-a-hash".to_owned(), hash.to_uppercase()] {
        assert!(matches!(
            cache.verify_for_grant(&cache_root, &source, &expected),
            Err(SkillScriptError::HashMismatch)
        ));
    }
}

#[test]
fn legacy_cache_root_is_inside_the_private_data_dir() {
    let user_root = Path::new("C:/data/users/abc");
    let root = legacy_cache_root(user_root);
    assert_eq!(
        root,
        user_root
            .join(crate::security::fs_guard::PRIVATE_DATA_DIR)
            .join("skill-snapshots")
    );
    assert!(FileSecurityGuard::contains_private_data_reference(
        &root.join("0123").to_string_lossy()
    ));
}
