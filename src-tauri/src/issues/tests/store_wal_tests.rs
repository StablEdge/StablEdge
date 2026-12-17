//! Q-49：任务库跑在 WAL + synchronous=NORMAL 下；升级前快照经备份接口拿到 WAL 里尚未
//! checkpoint 的写入；占着写锁的写事务不挡只读开库。

use super::fixtures::{create, db};
use crate::issues::constants::{ISSUES_DB_FILE, ISSUES_SCHEMA_VERSION};
use crate::issues::store;
use crate::issues::store_wal::is_wal_normal;
use crate::storage::db::upgrade_backup::UPGRADE_BACKUPS_DIR;
use rusqlite::{Connection, OpenFlags};
use std::path::{Path, PathBuf};

const OLD_VERSION: u32 = 8;
const WAL_SUFFIX: &str = "-wal";
const SET_VERSION_SQL: &str = "UPDATE app_meta SET value = ?1 WHERE key = 'schema_version'";
const COUNT_ISSUE_SQL: &str = "SELECT COUNT(*) FROM issue WHERE id = ?1";
const ISSUE_TITLE_SQL: &str = "SELECT title FROM issue WHERE id = ?1";
const SET_TITLE_SQL: &str = "UPDATE issue SET title = ?2 WHERE id = ?1";
const PENDING_TITLE: &str = "未提交的新标题";

fn wal_path(root: &Path) -> PathBuf {
    root.join(format!("{ISSUES_DB_FILE}{WAL_SUFFIX}"))
}

fn journal_mode(conn: &Connection) -> String {
    conn.pragma_query_value(None, "journal_mode", |row| row.get(0))
        .unwrap()
}

fn read_only(path: &Path) -> Connection {
    Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .unwrap()
}

fn count_issue(conn: &Connection, id: &str) -> i64 {
    conn.query_row(COUNT_ISSUE_SQL, [id], |row| row.get(0))
        .unwrap()
}

#[test]
fn open_puts_issues_db_in_wal_with_normal_sync() {
    let (_dir, conn) = db();
    assert_eq!(journal_mode(&conn).to_ascii_lowercase(), "wal");
    assert!(is_wal_normal(&conn));
}

/// 模式持久化在库文件里；之后开库走只读快路径，照样是 WAL + NORMAL，也不再迁移。
#[test]
fn wal_persists_and_reopen_keeps_normal_sync() {
    let (dir, conn) = db();
    drop(conn);
    let raw = Connection::open(dir.path().join(ISSUES_DB_FILE)).unwrap();
    assert_eq!(journal_mode(&raw).to_ascii_lowercase(), "wal");
    drop(raw);
    let reopened = store::open(dir.path()).unwrap();
    assert!(is_wal_normal(&reopened));
    assert_eq!(store::migrate_runs(dir.path()), 1);
}

/// 写入只在 `-wal` 里（单拷主文件看不到）时打升级快照：快照里要有这条写入，且是单文件。
#[test]
fn upgrade_snapshot_includes_uncheckpointed_wal_writes() {
    let (dir, mut writer) = db();
    writer.pragma_update(None, "wal_autocheckpoint", 0).unwrap();
    let issue = create(&mut writer);
    writer
        .execute(SET_VERSION_SQL, [OLD_VERSION.to_string()])
        .unwrap();
    assert!(std::fs::metadata(wal_path(dir.path())).unwrap().len() > 0);

    let main_only = tempfile::tempdir().unwrap();
    let main_bytes = std::fs::read(dir.path().join(ISSUES_DB_FILE)).unwrap();
    std::fs::write(main_only.path().join(ISSUES_DB_FILE), main_bytes).unwrap();
    let copy = Connection::open(main_only.path().join(ISSUES_DB_FILE)).unwrap();
    assert_eq!(count_issue(&copy, &issue.id), 0, "这条写入还只在 WAL 里");
    drop(copy);

    let reopened = store::open(dir.path()).unwrap();
    assert_eq!(store::migrate_runs(dir.path()), 2);
    let prefix = format!("{ISSUES_DB_FILE}.v{OLD_VERSION}-to-v{ISSUES_SCHEMA_VERSION}.");
    let snapshot = std::fs::read_dir(dir.path().join(UPGRADE_BACKUPS_DIR))
        .unwrap()
        .flatten()
        .find(|entry| entry.file_name().to_string_lossy().starts_with(&prefix))
        .expect("升级前快照")
        .path();
    let backup = read_only(&snapshot);
    assert_eq!(count_issue(&backup, &issue.id), 1, "快照含 WAL 里的写入");
    let version: String = backup
        .query_row(
            "SELECT value FROM app_meta WHERE key = 'schema_version'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(version, OLD_VERSION.to_string());
    assert_eq!(journal_mode(&backup).to_ascii_lowercase(), "delete");
    drop(backup);
    let mut snapshot_wal = snapshot.into_os_string();
    snapshot_wal.push(WAL_SUFFIX);
    assert!(!PathBuf::from(snapshot_wal).exists(), "快照是单文件");
    assert!(is_wal_normal(&reopened));
    drop(writer);
}

/// 另一个连接开着写事务、已经写了页：WAL 下只读开库与查询照常进行，读到的是已提交的内容。
#[test]
fn pending_write_does_not_block_read_only_open() {
    let (dir, mut conn) = db();
    let issue = create(&mut conn);
    drop(conn);
    let writer = Connection::open(dir.path().join(ISSUES_DB_FILE)).unwrap();
    writer.execute_batch("BEGIN IMMEDIATE;").unwrap();
    let updated = writer
        .execute(SET_TITLE_SQL, [issue.id.as_str(), PENDING_TITLE])
        .unwrap();
    assert_eq!(updated, 1);

    let started = std::time::Instant::now();
    let reader = store::open(dir.path()).unwrap();
    assert_eq!(count_issue(&reader, &issue.id), 1);
    let title: String = reader
        .query_row(ISSUE_TITLE_SQL, [&issue.id], |row| row.get(0))
        .unwrap();
    assert_ne!(issue.title, PENDING_TITLE);
    assert_eq!(title, issue.title, "读到的是已提交的旧标题");
    assert!(started.elapsed() < crate::storage::db::busy::SQLITE_BUSY_TIMEOUT);
    writer.execute_batch("ROLLBACK;").unwrap();
}

/// 最后一个连接关闭时 checkpoint：主文件单独就完整，`-wal` 不留内容。
#[test]
fn closing_last_connection_leaves_complete_main_file() {
    let (dir, mut conn) = db();
    let issue = create(&mut conn);
    drop(conn);
    let wal = wal_path(dir.path());
    assert!(!wal.exists() || std::fs::metadata(&wal).unwrap().len() == 0);
    let copied = tempfile::tempdir().unwrap();
    std::fs::copy(
        dir.path().join(ISSUES_DB_FILE),
        copied.path().join(ISSUES_DB_FILE),
    )
    .unwrap();
    let copy = read_only(&copied.path().join(ISSUES_DB_FILE));
    assert_eq!(count_issue(&copy, &issue.id), 1);
}
