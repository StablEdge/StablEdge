//! 启动失败页自救动作的单测：全部落在临时目录，不碰真实数据目录，也不真的拉起文件管理器。

use std::cell::RefCell;
use std::path::{Path, PathBuf};

use tempfile::tempdir;

use super::*;
use crate::diag::codes::{
    DIAGNOSTICS_DATA_DIR_OPEN_FAILED, DIAGNOSTICS_UI_PREFS_RESET_FAILED,
    DIAGNOSTICS_UI_PREFS_RESET_NOT_ALLOWED,
};

const STAMP: &str = "20261130-081200";
const UI_PREF_CODE: &str = ui_pref_codes::SCHEMA_MIGRATION_FAILED;

fn write(path: &Path, body: &str) {
    std::fs::write(path, body).unwrap();
}

fn read(path: &Path) -> String {
    std::fs::read_to_string(path).unwrap()
}

/// `<root>/ui_prefs.db.bak-<STAMP><tail>`。
fn backup(root: &Path, tail: &str) -> PathBuf {
    root.join(format!("ui_prefs.db.bak-{STAMP}{tail}"))
}

fn entries(root: &Path) -> usize {
    std::fs::read_dir(root).unwrap().count()
}

fn db_in(dir: &Path) -> PathBuf {
    let db = dir.join(UI_PREFS_DB_FILE);
    write(&db, "main");
    db
}

#[test]
fn data_dir_is_the_setup_config_dir() {
    // setup 里 `AppState::initialize` 取 `data_root::config_dir`；crash hook 转发同一个函数。
    assert_eq!(data_dir(), crate::storage::data_root::config_dir());
    assert_eq!(data_dir(), crate::crash::config_dir());
}

#[test]
fn open_dir_hands_the_existing_dir_to_the_launcher() {
    let root = tempdir().unwrap();
    let seen = RefCell::new(None::<PathBuf>);

    open_dir_with(root.path(), |dir| {
        *seen.borrow_mut() = Some(dir.to_path_buf());
        Ok(())
    })
    .unwrap();

    assert_eq!(seen.into_inner().as_deref(), Some(root.path()));
}

#[test]
fn open_dir_reports_missing_dir_and_launch_failure() {
    let root = tempdir().unwrap();
    let missing = root.path().join("missing");
    let error = open_dir_with(&missing, |_| panic!("must not launch")).unwrap_err();
    assert_eq!(error.code, DIAGNOSTICS_DATA_DIR_OPEN_FAILED);
    assert!(!missing.exists(), "open must not create the directory");

    let launch_error = || Err(std::io::Error::other("no explorer"));
    let error = open_dir_with(root.path(), |_| launch_error()).unwrap_err();
    assert_eq!(error.code, DIAGNOSTICS_DATA_DIR_OPEN_FAILED);
    assert!(error.message.contains("no explorer"));
}

#[test]
fn reset_rejects_other_startup_failures() {
    let root = tempdir().unwrap();
    let db = db_in(root.path());

    for code in [None, Some("STORAGE_SCHEMA_TOO_NEW"), Some("STARTUP_FAILED")] {
        let error = reset_ui_prefs_at(code, Some(&db), STAMP).unwrap_err();
        assert_eq!(error.code, DIAGNOSTICS_UI_PREFS_RESET_NOT_ALLOWED);
    }
    assert_eq!(read(&db), "main");
    assert_eq!(entries(root.path()), 1);
}

#[test]
fn reset_rejects_unrecorded_or_foreign_path() {
    let root = tempdir().unwrap();
    let error = reset_ui_prefs_at(Some(UI_PREF_CODE), None, STAMP).unwrap_err();
    assert_eq!(error.code, DIAGNOSTICS_UI_PREFS_RESET_NOT_ALLOWED);

    let other = root.path().join("user.db");
    write(&other, "user");
    let error = reset_ui_prefs_at(Some(UI_PREF_CODE), Some(&other), STAMP).unwrap_err();
    assert_eq!(error.code, DIAGNOSTICS_UI_PREFS_RESET_NOT_ALLOWED);
    assert_eq!(read(&other), "user");
}

#[test]
fn reset_renames_db_with_wal_and_shm_and_deletes_nothing() {
    let root = tempdir().unwrap();
    let db = db_in(root.path());
    write(&root.path().join("ui_prefs.db-wal"), "wal");
    write(&root.path().join("ui_prefs.db-shm"), "shm");

    let result = reset_ui_prefs_at(Some(UI_PREF_CODE), Some(&db), STAMP).unwrap();

    let main = backup(root.path(), "");
    let expected = crate::security::path_norm::external_string(&main);
    assert_eq!(result.backup_path, expected);
    assert!(!db.exists());
    assert!(!root.path().join("ui_prefs.db-wal").exists());
    assert!(!root.path().join("ui_prefs.db-shm").exists());
    assert_eq!(read(&main), "main");
    assert_eq!(read(&backup(root.path(), "-wal")), "wal");
    assert_eq!(read(&backup(root.path(), "-shm")), "shm");
    assert_eq!(entries(root.path()), 3);
}

#[test]
fn reset_without_companions_only_moves_the_db() {
    let root = tempdir().unwrap();
    let db = db_in(root.path());

    reset_ui_prefs_at(Some(UI_PREF_CODE), Some(&db), STAMP).unwrap();

    assert!(!db.exists());
    assert_eq!(read(&backup(root.path(), "")), "main");
    assert!(!backup(root.path(), "-wal").exists());
    assert_eq!(entries(root.path()), 1);
}

#[test]
fn reset_appends_sequence_when_backup_exists() {
    let root = tempdir().unwrap();
    let db = db_in(root.path());
    write(&backup(root.path(), ""), "older");
    // 只有附属文件的目标被占也要换序号，免得新旧备份的日志混在一起。
    write(&backup(root.path(), "-2-wal"), "older-wal");
    write(&root.path().join("ui_prefs.db-wal"), "wal");

    let result = reset_ui_prefs_at(Some(UI_PREF_CODE), Some(&db), STAMP).unwrap();

    let third = backup(root.path(), "-3");
    let expected = crate::security::path_norm::external_string(&third);
    assert_eq!(result.backup_path, expected);
    assert_eq!(read(&backup(root.path(), "")), "older");
    assert_eq!(read(&third), "main");
    assert_eq!(read(&backup(root.path(), "-3-wal")), "wal");
    assert_eq!(read(&backup(root.path(), "-2-wal")), "older-wal");
    assert_eq!(entries(root.path()), 4);
}

#[test]
fn reset_reports_missing_db_as_failed() {
    let root = tempdir().unwrap();
    let db = root.path().join(UI_PREFS_DB_FILE);

    let error = reset_ui_prefs_at(Some(UI_PREF_CODE), Some(&db), STAMP).unwrap_err();

    assert_eq!(error.code, DIAGNOSTICS_UI_PREFS_RESET_FAILED);
    assert_eq!(entries(root.path()), 0);
}
