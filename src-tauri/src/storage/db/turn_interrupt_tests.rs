use super::*;
use crate::storage::db::migration::read_schema_version;
use crate::storage::db::open_user_db;
use tempfile::tempdir;

fn insert_thread(conn: &Connection, id: &str) {
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden) \
         VALUES (?1, '', '{}', '1', 1, 0)",
        [id],
    )
    .unwrap();
}

fn record(reason: &str, at_ms: i64) -> InterruptRecord {
    InterruptRecord {
        reason: reason.to_string(),
        at_ms,
        ..InterruptRecord::default()
    }
}

#[test]
fn migration_only_creates_the_table_and_is_idempotent() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);")
        .unwrap();
    migrate_v51_to_v52(&conn).unwrap();
    migrate_v51_to_v52(&conn).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), 52);
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM thread_turn_interrupt", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn a_turn_runs_then_is_interrupted_or_completed() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    insert_thread(&conn, "t1");

    begin(&conn, "t1", "a1", &record("", 1)).unwrap();
    let running = get(&conn, "t1").unwrap().unwrap();
    assert!(running.running);
    assert_eq!(running.assistant_turn_id, "a1");

    let mut stage = record("", 2);
    stage.stage = "tool".to_string();
    stage.tools = vec!["terminal".to_string()];
    update_running(&conn, "t1", "a1", &stage).unwrap();
    assert_eq!(get(&conn, "t1").unwrap().unwrap().record, stage);

    let stopped = record("user_stop", 3);
    mark_interrupted(&conn, "t1", "a1", &stopped).unwrap();
    let stored = get(&conn, "t1").unwrap().unwrap();
    assert!(!stored.running);
    assert_eq!(stored.record, stopped);

    // 新一轮开始覆盖旧行；只有同一轮的完成才删得掉它。
    begin(&conn, "t1", "a2", &record("", 4)).unwrap();
    mark_completed(&conn, "t1", "a1").unwrap();
    assert_eq!(get(&conn, "t1").unwrap().unwrap().assistant_turn_id, "a2");
    mark_completed(&conn, "t1", "a2").unwrap();
    assert_eq!(get(&conn, "t1").unwrap(), None);
}

#[test]
fn stale_running_row_settles_once_as_app_exit() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    insert_thread(&conn, "t1");
    let mut started = record("", 5);
    started.prior_interrupts = 2;
    begin(&conn, "t1", "a1", &started).unwrap();

    let settled = settle_stale_running(&conn, "t1", "app_exit")
        .unwrap()
        .expect("settled");
    assert_eq!(settled.assistant_turn_id, "a1");
    assert_eq!(settled.record.reason, "app_exit");
    assert_eq!(settled.record.prior_interrupts, 2);
    let stored = get(&conn, "t1").unwrap().unwrap();
    assert!(!stored.running);
    assert_eq!(stored.record, settled.record);
    assert_eq!(settle_stale_running(&conn, "t1", "app_exit").unwrap(), None);
    assert_eq!(
        settle_stale_running(&conn, "ghost", "app_exit").unwrap(),
        None
    );
}

#[test]
fn unknown_threads_are_not_recorded() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    begin(&conn, "task-node", "a1", &record("", 1)).unwrap();
    assert_eq!(get(&conn, "task-node").unwrap(), None);
}
