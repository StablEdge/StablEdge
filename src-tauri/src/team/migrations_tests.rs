use super::constants::{TEAM_DB_FILE, TEAM_SCHEMA_VERSION};
use super::store::{migrate, open};
use crate::storage::db::busy::SQLITE_BUSY_TIMEOUT;
use rusqlite::Connection;
use std::path::Path;
use std::sync::{mpsc, Arc, Barrier};
use std::time::Duration;

/// 另一连接持有写锁的时长：远小于 busy_timeout。
const HOLD_LOCK_FOR: Duration = Duration::from_millis(150);
/// 故意调短的等锁时长：如果 migrate 去申请写锁，必然等不到而报 BUSY。
const SHORT_BUSY_TIMEOUT: Duration = Duration::from_millis(20);

fn team_db_conn(root: &Path, timeout: Duration) -> Connection {
    let conn = Connection::open(root.join(TEAM_DB_FILE)).unwrap();
    conn.busy_timeout(timeout).unwrap();
    conn
}

/// 另起线程用独立连接持有 team.db 写锁 `HOLD_LOCK_FOR` 后提交；返回时锁已拿住。
fn hold_team_db_write_lock(root: &Path) -> std::thread::JoinHandle<()> {
    let root = root.to_path_buf();
    let (locked_tx, locked_rx) = mpsc::channel();
    let holder = std::thread::spawn(move || {
        let conn = team_db_conn(&root, SQLITE_BUSY_TIMEOUT);
        conn.execute_batch("BEGIN IMMEDIATE").unwrap();
        locked_tx.send(()).unwrap();
        std::thread::sleep(HOLD_LOCK_FOR);
        conn.execute_batch("COMMIT").unwrap();
    });
    locked_rx.recv().unwrap();
    holder
}

fn version(conn: &Connection) -> String {
    conn.query_row(
        "SELECT value FROM app_meta WHERE key = 'schema_version'",
        [],
        |row| row.get(0),
    )
    .unwrap()
}

/// 并发首开把版本写回 v2、而列已删掉的库：再打开时跳过已做过的 v3，继续迁到最新。
#[test]
fn stuck_v2_library_without_cap_column_heals() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT INTO app_meta VALUES ('schema_version', '2');
         CREATE TABLE team_role (id TEXT PRIMARY KEY, tools_json TEXT NOT NULL);
         CREATE TABLE team (id TEXT PRIMARY KEY, name TEXT NOT NULL);
         CREATE TABLE team_conversation (thread_id TEXT PRIMARY KEY, team_id TEXT);
         INSERT INTO team VALUES ('t1', '旧团队');",
    )
    .unwrap();
    migrate(&mut conn).unwrap();
    assert_eq!(version(&conn), TEAM_SCHEMA_VERSION.to_string());
    let teams: i64 = conn
        .query_row("SELECT COUNT(*) FROM team", [], |row| row.get(0))
        .unwrap();
    assert_eq!(teams, 1);
}

/// 版本已是最新时不拿写锁：别的连接持有写锁、本连接等锁时长极短，打开仍立即成功。
#[test]
fn up_to_date_library_does_not_take_the_write_lock() {
    let dir = tempfile::tempdir().unwrap();
    drop(open(dir.path()).unwrap());
    let holder = hold_team_db_write_lock(dir.path());
    let mut conn = team_db_conn(dir.path(), SHORT_BUSY_TIMEOUT);
    let result = migrate(&mut conn);
    holder.join().unwrap();
    result.unwrap();
    assert_eq!(version(&conn), TEAM_SCHEMA_VERSION.to_string());
}

/// 需要迁移时：等别的连接释放写锁后在锁内复核版本，正常迁到最新且不丢数据。
#[test]
fn outdated_library_migrates_after_waiting_for_the_write_lock() {
    let dir = tempfile::tempdir().unwrap();
    team_db_conn(dir.path(), SQLITE_BUSY_TIMEOUT)
        .execute_batch(
            "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO app_meta VALUES ('schema_version', '2');
             CREATE TABLE team_role (id TEXT PRIMARY KEY, tools_json TEXT NOT NULL);
             CREATE TABLE team (id TEXT PRIMARY KEY, name TEXT NOT NULL);
             CREATE TABLE team_conversation (thread_id TEXT PRIMARY KEY, team_id TEXT);
             INSERT INTO team VALUES ('t1', '旧团队');",
        )
        .unwrap();
    let holder = hold_team_db_write_lock(dir.path());
    let mut conn = team_db_conn(dir.path(), SQLITE_BUSY_TIMEOUT);
    migrate(&mut conn).unwrap();
    holder.join().unwrap();
    assert_eq!(version(&conn), TEAM_SCHEMA_VERSION.to_string());
    let teams: i64 = conn
        .query_row("SELECT COUNT(*) FROM team", [], |row| row.get(0))
        .unwrap();
    assert_eq!(teams, 1);
}

/// 多个窗口同时首开新库：都成功，版本停在最新，不会被后来者写回旧档。
#[test]
fn concurrent_first_open_migrates_once() {
    const OPENERS: usize = 4;
    let dir = tempfile::tempdir().unwrap();
    let root = Arc::new(dir.path().to_path_buf());
    let barrier = Arc::new(Barrier::new(OPENERS));
    let handles: Vec<_> = (0..OPENERS)
        .map(|_| {
            let root = Arc::clone(&root);
            let barrier = Arc::clone(&barrier);
            std::thread::spawn(move || {
                barrier.wait();
                open(&root).map(|_| ())
            })
        })
        .collect();
    for handle in handles {
        handle.join().unwrap().unwrap();
    }
    let conn = open(&root).unwrap();
    assert_eq!(version(&conn), TEAM_SCHEMA_VERSION.to_string());
}
