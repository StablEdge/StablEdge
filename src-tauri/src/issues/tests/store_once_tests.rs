//! Q-49：任务库每个进程、每个库路径只迁移一次；之后开库只做只读检查，不再 `BEGIN IMMEDIATE`。
//! 版本落后、库结构变了、文件被数据找回换掉时照常重新迁移（含升级快照与末档兜底补列）。

use super::fixtures::{create, db};
use crate::issues::constants::{ISSUES_DB_FILE, ISSUES_SCHEMA_VERSION};
use crate::issues::self_start::{ISSUE_TABLE, SELF_STARTED_AT_COLUMN};
use crate::issues::store;
use crate::storage::db::upgrade_backup::UPGRADE_BACKUPS_DIR;
use rusqlite::Connection;
use std::path::Path;

const OLD_VERSION: u32 = 8;
const THREADS: usize = 8;
const ROUNDS: usize = 25;
const COUNT_ISSUES_SQL: &str = "SELECT COUNT(*) FROM issue";

fn raw(root: &Path) -> Connection {
    Connection::open(root.join(ISSUES_DB_FILE)).unwrap()
}

fn version(conn: &Connection) -> String {
    conn.query_row(
        "SELECT value FROM app_meta WHERE key = 'schema_version'",
        [],
        |row| row.get(0),
    )
    .unwrap()
}

fn cookie(conn: &Connection) -> i64 {
    conn.pragma_query_value(None, "schema_version", |row| row.get(0))
        .unwrap()
}

fn has_self_started(conn: &Connection) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
        [ISSUE_TABLE, SELF_STARTED_AT_COLUMN],
        |row| row.get(0),
    )
    .unwrap()
}

fn drop_self_started(conn: &Connection) {
    conn.execute_batch(&format!(
        "ALTER TABLE {ISSUE_TABLE} DROP COLUMN {SELF_STARTED_AT_COLUMN};"
    ))
    .unwrap();
}

fn count_issues(conn: &Connection) -> i64 {
    conn.query_row(COUNT_ISSUES_SQL, [], |row| row.get(0))
        .unwrap()
}

#[test]
fn second_open_runs_no_migration() {
    let (dir, conn) = db();
    assert_eq!(store::migrate_runs(dir.path()), 1);
    drop(conn);
    for _ in 0..3 {
        drop(store::open(dir.path()).unwrap());
    }
    assert_eq!(
        store::migrate_runs(dir.path()),
        1,
        "已迁移过就不再进 migrate"
    );
}

/// 另一个连接一直占着写锁：只读检查要立刻开得出来、查得动（以前要排满 busy_timeout 后报 locked）。
#[test]
fn open_while_another_connection_holds_the_write_lock() {
    let (dir, mut conn) = db();
    create(&mut conn);
    drop(conn);
    let holder = raw(dir.path());
    holder.execute_batch("BEGIN IMMEDIATE;").unwrap();

    let started = std::time::Instant::now();
    let reader = store::open(dir.path()).unwrap();
    assert_eq!(count_issues(&reader), 1);
    assert!(started.elapsed() < crate::storage::db::busy::SQLITE_BUSY_TIMEOUT);
    assert_eq!(store::migrate_runs(dir.path()), 1);
    holder.execute_batch("ROLLBACK;").unwrap();
}

/// 只改了 `app_meta` 版本号（schema cookie 不变）也要重新迁移，并照常先打升级快照。
#[test]
fn outdated_version_migrates_again_with_snapshot() {
    let (dir, mut conn) = db();
    let issue = create(&mut conn);
    drop(conn);
    raw(dir.path())
        .execute(
            "UPDATE app_meta SET value = ?1 WHERE key = 'schema_version'",
            [OLD_VERSION.to_string()],
        )
        .unwrap();

    let reopened = store::open(dir.path()).unwrap();
    assert_eq!(store::migrate_runs(dir.path()), 2);
    assert_eq!(version(&reopened), ISSUES_SCHEMA_VERSION.to_string());
    let prefix = format!("{ISSUES_DB_FILE}.v{OLD_VERSION}-to-v{ISSUES_SCHEMA_VERSION}.");
    let snapshots: Vec<String> = std::fs::read_dir(dir.path().join(UPGRADE_BACKUPS_DIR))
        .unwrap()
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .filter(|name| name.starts_with(&prefix))
        .collect();
    assert_eq!(snapshots.len(), 1, "{snapshots:?}");
    let kept: i64 = reopened
        .query_row(
            "SELECT COUNT(*) FROM issue WHERE id = ?1",
            [&issue.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(kept, 1);
}

/// v11 回归：已是末档却缺 `self_started_at` 的库，开库照样由兜底补上（库结构变了，标记失效）。
#[test]
fn v11_missing_self_started_is_backfilled_on_open() {
    let (dir, conn) = db();
    drop(conn);
    let editor = raw(dir.path());
    drop_self_started(&editor);
    assert_eq!(version(&editor), ISSUES_SCHEMA_VERSION.to_string());
    drop(editor);

    let reopened = store::open(dir.path()).unwrap();
    assert!(has_self_started(&reopened));
    assert_eq!(store::migrate_runs(dir.path()), 2);
    drop(reopened);
    drop(store::open(dir.path()).unwrap());
    assert_eq!(store::migrate_runs(dir.path()), 2, "补完后不再重复迁移");
}

/// 数据找回整文件换掉 `issues.db`：换进来的库即使 schema cookie 恰好与旧标记相同，
/// 显式作废标记（数据找回替换后调用）后也会重新迁移、补列。
#[test]
fn replaced_file_is_migrated_again_after_forget() {
    let (dir, conn) = db();
    let marked_cookie = cookie(&conn);
    drop(conn);

    let other = tempfile::tempdir().unwrap();
    let mut replacement = store::open(other.path()).unwrap();
    create(&mut replacement);
    drop_self_started(&replacement);
    replacement
        .pragma_update(None, "schema_version", marked_cookie)
        .unwrap();
    drop(replacement);
    std::fs::copy(
        other.path().join(ISSUES_DB_FILE),
        dir.path().join(ISSUES_DB_FILE),
    )
    .unwrap();

    let stale = store::open(dir.path()).unwrap();
    assert!(
        !has_self_started(&stale),
        "cookie 撞上时只靠 cookie 认不出换了文件"
    );
    drop(stale);

    store::forget_verified(dir.path());
    let reopened = store::open(dir.path()).unwrap();
    assert!(has_self_started(&reopened));
    assert_eq!(count_issues(&reopened), 1, "换进来的任务还在");
    assert_eq!(store::migrate_runs(dir.path()), 2);
}

/// 多线程同时首开：只有一个线程真正迁移，其余在锁内看到已是最新直接返回。
#[test]
fn concurrent_first_opens_migrate_once() {
    let dir = tempfile::tempdir().unwrap();
    std::thread::scope(|scope| {
        for _ in 0..THREADS {
            scope.spawn(|| drop(store::open(dir.path()).unwrap()));
        }
    });
    assert_eq!(store::migrate_runs(dir.path()), 1);
}

/// 多线程并发开库 + 只读查询，另有连接占着写锁，也不报 locked。
#[test]
fn concurrent_opens_and_reads_do_not_report_locked() {
    let (dir, mut conn) = db();
    create(&mut conn);
    drop(conn);
    let holder = raw(dir.path());
    holder.execute_batch("BEGIN IMMEDIATE;").unwrap();

    let failures = std::sync::Mutex::new(Vec::new());
    std::thread::scope(|scope| {
        for _ in 0..THREADS {
            scope.spawn(|| {
                for _ in 0..ROUNDS {
                    let result = store::open(dir.path()).and_then(|conn| {
                        conn.query_row(COUNT_ISSUES_SQL, [], |row| row.get::<_, i64>(0))
                            .map_err(|e| e.to_string())
                    });
                    if let Err(error) = result {
                        failures.lock().unwrap().push(error);
                    }
                }
            });
        }
    });
    holder.execute_batch("ROLLBACK;").unwrap();
    let failures = failures.into_inner().unwrap();
    assert!(failures.is_empty(), "{failures:?}");
    assert_eq!(store::migrate_runs(dir.path()), 1);
}

/// 打不开的库照旧报错（fail-closed），不会因为记过标记就放行。
#[test]
fn unreadable_file_still_fails_after_mark() {
    let (dir, conn) = db();
    drop(conn);
    std::fs::write(dir.path().join(ISSUES_DB_FILE), b"not a sqlite database").unwrap();
    assert!(store::open(dir.path()).is_err());
}
