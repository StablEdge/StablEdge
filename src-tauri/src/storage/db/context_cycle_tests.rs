use super::*;
use crate::storage::db::migration::read_schema_version;
use crate::storage::db::open_user_db;
use tempfile::tempdir;

fn cycle(id: &str, snapshot: &str) -> ContextCycle {
    ContextCycle {
        cycle_id: id.to_string(),
        anchor: String::new(),
        snapshot: snapshot.to_string(),
        baseline_json: r#"{"plugins":"sha256:p"}"#.to_string(),
        started_at_ms: 1,
    }
}

fn insert_thread(conn: &Connection, id: &str) {
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden) \
         VALUES (?1, '', '{}', '1', 1, 0)",
        [id],
    )
    .unwrap();
}

#[test]
fn migration_only_creates_the_table_and_is_idempotent() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);")
        .unwrap();
    migrate_v50_to_v51(&conn).unwrap();
    migrate_v50_to_v51(&conn).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), 51);
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM thread_context_cycle", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn commit_starts_and_replaces_cycles_under_cas() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    insert_thread(&conn, "t1");
    assert_eq!(get(&conn, "t1").unwrap(), None);

    let first = cycle("c1", "snapshot one");
    assert_eq!(
        commit(&conn, "t1", "", &first).unwrap(),
        CommitOutcome::Committed
    );
    assert_eq!(get(&conn, "t1").unwrap(), Some(first.clone()));
    // 响应丢失后原样重发仍算成功。
    assert_eq!(
        commit(&conn, "t1", "", &first).unwrap(),
        CommitOutcome::Committed
    );

    let second = cycle("c2", "snapshot two");
    assert_eq!(
        commit(&conn, "t1", "", &second).unwrap(),
        CommitOutcome::Conflict {
            stored_cycle_id: "c1".to_string()
        }
    );
    assert_eq!(
        commit(&conn, "t1", "c1", &second).unwrap(),
        CommitOutcome::Committed
    );
    assert_eq!(get(&conn, "t1").unwrap(), Some(second));
}

#[test]
fn commit_refuses_unknown_threads() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    assert_eq!(
        commit(&conn, "missing", "", &cycle("c1", "s")).unwrap(),
        CommitOutcome::ThreadMissing
    );
    assert_eq!(get(&conn, "missing").unwrap(), None);
}

#[test]
fn copy_gives_the_fork_the_parent_cycle() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    insert_thread(&conn, "parent");
    insert_thread(&conn, "child");
    insert_thread(&conn, "other");
    commit(&conn, "parent", "", &cycle("c1", "parent snapshot")).unwrap();

    copy(&conn, "parent", "child").unwrap();
    copy(&conn, "nobody", "other").unwrap();

    assert_eq!(get(&conn, "child").unwrap(), get(&conn, "parent").unwrap());
    assert_eq!(get(&conn, "other").unwrap(), None);
}
