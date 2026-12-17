//! 任务库升级前快照：旧版本库打开时先在 `upgrade_backups/` 留一份，已是当前版本不再打。

use super::fixtures::{create, db};
use crate::issues::colleague::schema::{COLLEAGUE_TASK_TABLE, STARTED_AT_COLUMN};
use crate::issues::constants::{ISSUES_DB_FILE, ISSUES_SCHEMA_VERSION};
use crate::issues::store;
use crate::storage::db::upgrade_backup::UPGRADE_BACKUPS_DIR;
use std::path::Path;

/// v8 → v9 是明早真机要走的那一档。
const OLD_VERSION: u32 = 8;
const SNAPSHOT_SUFFIX: &str = ".bak";
const SNAPSHOT_FAILED: &str = "升级前快照失败";
const SCHEMA_VERSION_SQL: &str = "SELECT value FROM app_meta WHERE key = 'schema_version'";

/// 把现有库退回 [`OLD_VERSION`]：去掉 v9 才加的派任务 `started_at` 列、版本号写回 v8。
/// 返回已写入的任务 id。
fn v8_db() -> (tempfile::TempDir, String) {
    let (dir, mut conn) = db();
    let issue = create(&mut conn);
    conn.execute_batch(&format!(
        "ALTER TABLE {COLLEAGUE_TASK_TABLE} DROP COLUMN {STARTED_AT_COLUMN};"
    ))
    .unwrap();
    conn.execute(
        "UPDATE app_meta SET value = ?1 WHERE key = 'schema_version'",
        [OLD_VERSION.to_string()],
    )
    .unwrap();
    assert!(!has_column(&conn, COLLEAGUE_TASK_TABLE, STARTED_AT_COLUMN));
    drop(conn);
    (dir, issue.id)
}

fn has_column(conn: &rusqlite::Connection, table: &str, column: &str) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
        [table, column],
        |row| row.get(0),
    )
    .unwrap()
}

fn snapshots(user_root: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(user_root.join(UPGRADE_BACKUPS_DIR)) else {
        return Vec::new();
    };
    entries
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .filter(|name| name.starts_with(ISSUES_DB_FILE) && name.ends_with(SNAPSHOT_SUFFIX))
        .collect()
}

#[test]
fn opening_a_v8_db_keeps_a_snapshot_before_migrating() {
    let (dir, mut conn) = db();
    let issue = create(&mut conn);
    conn.execute(
        "UPDATE app_meta SET value = ?1 WHERE key = 'schema_version'",
        [OLD_VERSION.to_string()],
    )
    .unwrap();
    drop(conn);

    let reopened = store::open(dir.path()).unwrap();
    let prefix = format!("{ISSUES_DB_FILE}.v{OLD_VERSION}-to-v{ISSUES_SCHEMA_VERSION}.");
    let found = snapshots(dir.path());
    assert_eq!(found.len(), 1, "{found:?}");
    assert!(found[0].starts_with(&prefix), "{found:?}");

    let backup =
        rusqlite::Connection::open(dir.path().join(UPGRADE_BACKUPS_DIR).join(&found[0])).unwrap();
    let version: String = backup
        .query_row(
            "SELECT value FROM app_meta WHERE key = 'schema_version'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(version, OLD_VERSION.to_string());
    let kept: i64 = backup
        .query_row(
            "SELECT COUNT(*) FROM issue WHERE id = ?1",
            [&issue.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(kept, 1, "快照里要有迁移前已写入的任务");
    let migrated: String = reopened
        .query_row(
            "SELECT value FROM app_meta WHERE key = 'schema_version'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(migrated, ISSUES_SCHEMA_VERSION.to_string());
}

/// 快照目录的位置被一个普通文件占住：建目录必定失败（不依赖权限，Windows 上也稳定）。
/// 打开要报错、不迁移，原有任务原样留着。
#[test]
fn snapshot_failure_aborts_open_without_migrating() {
    let (dir, issue_id) = v8_db();
    let blocker = dir.path().join(UPGRADE_BACKUPS_DIR);
    std::fs::write(&blocker, b"not a directory").unwrap();

    let error = store::open(dir.path()).unwrap_err();
    assert!(error.contains(SNAPSHOT_FAILED), "{error}");
    assert!(blocker.is_file(), "占位文件不被动");

    let raw = rusqlite::Connection::open(dir.path().join(ISSUES_DB_FILE)).unwrap();
    let version: String = raw
        .query_row(SCHEMA_VERSION_SQL, [], |row| row.get(0))
        .unwrap();
    assert_eq!(version, OLD_VERSION.to_string(), "快照失败就不迁移");
    let kept: i64 = raw
        .query_row(
            "SELECT COUNT(*) FROM issue WHERE id = ?1",
            [&issue_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(kept, 1, "原有任务行还在");
    assert!(
        !has_column(&raw, COLLEAGUE_TASK_TABLE, STARTED_AT_COLUMN),
        "v9 才有的列没有被加上"
    );
}

#[test]
fn opening_a_current_db_adds_no_snapshot() {
    let (dir, conn) = db();
    drop(conn);
    drop(store::open(dir.path()).unwrap());
    assert!(snapshots(dir.path()).is_empty());
}
