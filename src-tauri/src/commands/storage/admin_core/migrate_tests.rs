//! 迁移的文件系统部分与撤回（故障注入：复制函数换成会失败 / 少拷的版本）。

use std::path::{Path, PathBuf};

use super::super::migrate_fs::{
    backup_path_for, check_target, copy_verify_blocking, is_empty_or_absent, prepare_target,
    retire_blocking, rollback_target, BACKUP_SUFFIX,
};
use super::super::{codes, MigrateKind};
use super::busy_error;
use crate::commands::storage::types::codes as storage_codes;

fn write(path: &Path, body: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, body).unwrap();
}

fn source_with_files(root: &Path) -> PathBuf {
    let src = root.join("kb");
    write(&src.join("a.md"), "alpha");
    write(&src.join("sub").join("b.md"), "bravo bravo");
    src
}

/// 拷一个文件就报错：模拟复制到一半磁盘满。
fn copy_half_then_fail(src: &Path, dst: &Path) -> std::io::Result<u64> {
    std::fs::create_dir_all(dst)?;
    std::fs::copy(src.join("a.md"), dst.join("a.md"))?;
    Err(std::io::Error::other("disk full"))
}

/// 什么都不拷却报成功：核对大小要拦下。
fn copy_nothing(_src: &Path, _dst: &Path) -> std::io::Result<u64> {
    Ok(0)
}

#[test]
fn kind_round_trips_and_rejects_unknown() {
    for kind in [MigrateKind::KnowledgeBase, MigrateKind::PluginData] {
        assert_eq!(MigrateKind::parse(kind.as_str()).unwrap(), kind);
    }
    let error = MigrateKind::parse("skills").unwrap_err();
    assert_eq!(error.code, codes::STORAGE_MIGRATE_KIND_UNSUPPORTED);
}

#[test]
fn nested_target_has_its_own_code() {
    let tmp = tempfile::tempdir().unwrap();
    let src = source_with_files(tmp.path());
    let error = check_target(&src, &src.join("inner"), MigrateKind::PluginData).unwrap_err();
    assert_eq!(error.code, codes::STORAGE_MIGRATE_TARGET_NESTED);
    let reverse = check_target(&src, tmp.path(), MigrateKind::PluginData).unwrap_err();
    assert_eq!(reverse.code, codes::STORAGE_MIGRATE_TARGET_NESTED);
}

#[test]
fn target_must_be_empty_or_absent() {
    let tmp = tempfile::tempdir().unwrap();
    let src = source_with_files(tmp.path());
    let absent = tmp.path().join("new");
    assert!(check_target(&src, &absent, MigrateKind::PluginData).is_ok());
    std::fs::create_dir_all(&absent).unwrap();
    assert!(check_target(&src, &absent, MigrateKind::PluginData).is_ok());
    write(&absent.join("keep.txt"), "user file");
    let error = check_target(&src, &absent, MigrateKind::PluginData).unwrap_err();
    assert_eq!(error.code, codes::STORAGE_MIGRATE_TARGET_NOT_EMPTY);
    let file_target = tmp.path().join("file.txt");
    write(&file_target, "x");
    assert!(!is_empty_or_absent(&file_target).unwrap());
}

#[test]
fn copy_failure_then_rollback_removes_created_target() {
    let tmp = tempfile::tempdir().unwrap();
    let src = source_with_files(tmp.path());
    let dst = tmp.path().join("new");
    let target = prepare_target(&dst).unwrap();
    assert!(target.created);
    let error = copy_verify_blocking(&src, &dst, copy_half_then_fail).unwrap_err();
    assert_eq!(error.code, storage_codes::STORAGE_OP_FAILED);
    assert!(
        dst.join("a.md").exists(),
        "half copy is on disk before rollback"
    );
    rollback_target(&target);
    assert!(!dst.exists());
    assert!(src.join("sub").join("b.md").exists(), "source untouched");
}

#[test]
fn rollback_keeps_preexisting_empty_target_but_clears_it() {
    let tmp = tempfile::tempdir().unwrap();
    let src = source_with_files(tmp.path());
    let dst = tmp.path().join("chosen");
    std::fs::create_dir_all(&dst).unwrap();
    let target = prepare_target(&dst).unwrap();
    assert!(!target.created);
    assert!(copy_verify_blocking(&src, &dst, copy_half_then_fail).is_err());
    rollback_target(&target);
    assert!(dst.is_dir());
    assert!(is_empty_or_absent(&dst).unwrap());
}

#[test]
fn short_copy_fails_verification() {
    let tmp = tempfile::tempdir().unwrap();
    let src = source_with_files(tmp.path());
    let dst = tmp.path().join("new");
    std::fs::create_dir_all(&dst).unwrap();
    let error = copy_verify_blocking(&src, &dst, copy_nothing).unwrap_err();
    assert_eq!(error.code, codes::STORAGE_MIGRATE_VERIFY_FAILED);
}

#[test]
fn missing_source_copies_nothing() {
    let tmp = tempfile::tempdir().unwrap();
    let moved = copy_verify_blocking(
        &tmp.path().join("none"),
        &tmp.path().join("new"),
        copy_nothing,
    )
    .unwrap();
    assert_eq!(moved, 0);
}

#[test]
fn knowledge_base_old_dir_becomes_backup() {
    let tmp = tempfile::tempdir().unwrap();
    let src = source_with_files(tmp.path());
    let retired = retire_blocking(&src, MigrateKind::KnowledgeBase, "20261130-101500");
    let backup = retired.backup_path.expect("renamed");
    assert_eq!(backup, backup_path_for(&src, "20261130-101500"));
    assert!(backup
        .file_name()
        .unwrap()
        .to_string_lossy()
        .contains(BACKUP_SUFFIX));
    assert!(backup.join("a.md").exists());
    assert!(!src.exists());
    assert!(retired.left.is_none());
}

#[test]
fn backup_name_clash_leaves_old_dir_in_place() {
    let tmp = tempfile::tempdir().unwrap();
    let src = source_with_files(tmp.path());
    std::fs::create_dir_all(backup_path_for(&src, "stamp")).unwrap();
    let retired = retire_blocking(&src, MigrateKind::KnowledgeBase, "stamp");
    assert_eq!(retired.left.as_deref(), Some(src.as_path()));
    assert!(retired.backup_path.is_none());
    assert!(src.exists());
}

#[test]
fn plugin_data_old_dir_is_deleted() {
    let tmp = tempfile::tempdir().unwrap();
    let src = source_with_files(tmp.path());
    let retired = retire_blocking(&src, MigrateKind::PluginData, "stamp");
    assert_eq!(retired, Default::default());
    assert!(!src.exists());
}

#[test]
fn busy_error_lists_running_threads() {
    let error = busy_error(vec!["t1".into(), "t2".into()]);
    assert_eq!(error.code, codes::STORAGE_MIGRATE_BUSY);
    assert!(error.retryable);
    let details = error.details.expect("details");
    assert_eq!(
        details.running_thread_ids,
        Some(vec!["t1".to_string(), "t2".to_string()])
    );
}
