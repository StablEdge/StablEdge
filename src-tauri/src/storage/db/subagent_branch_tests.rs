use super::*;
use crate::storage::db::migration::read_schema_version;
use crate::storage::db::open_user_db;
use tempfile::tempdir;

fn row(thread_id: &str, name: &str, kind: &str, created: i64) -> BranchRow {
    BranchRow {
        thread_id: thread_id.into(),
        name: name.into(),
        branch: format!("stabledge/{thread_id}/{name}"),
        kind: kind.into(),
        repo_key: "repo".into(),
        repo_root: "/repo".into(),
        base_root: "/repo".into(),
        base_branch: Some("main".into()),
        base_commit: "abc".into(),
        state: STATE_OPEN.into(),
        pending: None,
        created_at_ms: created,
        updated_at_ms: created,
    }
}

fn add_thread(conn: &Connection, id: &str) {
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at) VALUES (?1, 't', '{}', '0')",
        [id],
    )
    .unwrap();
}

#[test]
fn migration_only_creates_the_table_and_is_idempotent() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);\
         CREATE TABLE thread (id TEXT PRIMARY KEY);",
    )
    .unwrap();
    migrate_v53_to_v54(&conn).unwrap();
    migrate_v53_to_v54(&conn).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), 54);
    assert!(list_thread(&conn, "t1").unwrap().is_empty());
}

#[test]
fn names_are_unique_per_thread_and_integration_lists_last() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    assert!(insert(&conn, &row("t1", INTEGRATION_NAME, KIND_INTEGRATION, 1)).unwrap());
    assert!(insert(&conn, &row("t1", "b", KIND_TASK, 3)).unwrap());
    assert!(insert(&conn, &row("t1", "a", KIND_TASK, 2)).unwrap());
    assert!(!insert(&conn, &row("t1", "a", KIND_TASK, 9)).unwrap());
    assert!(insert(&conn, &row("t2", "a", KIND_TASK, 2)).unwrap());
    let names: Vec<_> = list_thread(&conn, "t1")
        .unwrap()
        .into_iter()
        .map(|r| r.name)
        .collect();
    assert_eq!(names, ["a", "b", INTEGRATION_NAME]);
}

#[test]
fn state_and_pending_merge_round_trip() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert(&conn, &row("t1", INTEGRATION_NAME, KIND_INTEGRATION, 1)).unwrap();
    let pending = PendingMerge {
        rev: "stabledge/t1/a".into(),
        name: "a".into(),
        strategy: "merge".into(),
    };
    let key = BranchKey {
        thread_id: "t1",
        repo_key: "repo",
        name: INTEGRATION_NAME,
    };
    set_pending(&conn, key, Some(&pending), 5).unwrap();
    let got = get_integration(&conn, "t1", "repo").unwrap().unwrap();
    assert_eq!(got.pending, Some(pending));
    assert_eq!(got.updated_at_ms, 5);
    set_pending(&conn, key, None, 6).unwrap();
    set_state(&conn, key, STATE_APPLIED, 7).unwrap();
    let got = get_integration(&conn, "t1", "repo").unwrap().unwrap();
    assert_eq!((got.pending, got.state.as_str()), (None, STATE_APPLIED));
    delete(&conn, key).unwrap();
    assert!(get_integration(&conn, "t1", "repo").unwrap().is_none());
}

#[test]
fn integrations_are_per_repo_and_task_lookup_ignores_them() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    let mut other = row("t1", INTEGRATION_NAME, KIND_INTEGRATION, 2);
    other.repo_key = "other".into();
    assert!(insert(&conn, &row("t1", INTEGRATION_NAME, KIND_INTEGRATION, 1)).unwrap());
    assert!(insert(&conn, &other).unwrap());
    let keys: Vec<_> = integrations(&conn, "t1")
        .unwrap()
        .into_iter()
        .map(|r| r.repo_key)
        .collect();
    assert_eq!(keys, ["repo", "other"]);
    assert!(get_task(&conn, "t1", INTEGRATION_NAME).unwrap().is_none());
}

#[test]
fn orphans_are_branches_of_deleted_threads() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    add_thread(&conn, "alive");
    insert(&conn, &row("alive", "a", KIND_TASK, 1)).unwrap();
    insert(&conn, &row("gone", "a", KIND_TASK, 1)).unwrap();
    insert(&conn, &row("gone", INTEGRATION_NAME, KIND_INTEGRATION, 2)).unwrap();
    let orphaned: Vec<_> = orphans(&conn)
        .unwrap()
        .into_iter()
        .map(|r| (r.thread_id, r.name))
        .collect();
    assert_eq!(
        orphaned,
        [
            ("gone".to_string(), "a".to_string()),
            ("gone".to_string(), INTEGRATION_NAME.to_string())
        ]
    );
}
