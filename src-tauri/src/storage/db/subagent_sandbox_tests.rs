use super::*;
use crate::storage::db::migration::read_schema_version;
use crate::storage::db::open_user_db;
use tempfile::tempdir;

fn row(slot: u32, state: &str, thread_id: Option<&str>) -> SlotRow {
    SlotRow {
        repo_key: "repo".into(),
        slot,
        repo_root: "/repo".into(),
        state: state.into(),
        thread_id: thread_id.map(str::to_string),
        scope_id: thread_id.map(|t| format!("worktree-{t}")),
        branch: thread_id.map(|t| format!("stabledge/{t}")),
        base: Some("abc".into()),
        dep_state: String::new(),
        created_at_ms: 1,
        last_used_at_ms: 1,
    }
}

#[test]
fn migration_only_creates_the_table_and_is_idempotent() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);")
        .unwrap();
    migrate_v52_to_v53(&conn).unwrap();
    migrate_v52_to_v53(&conn).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), 53);
    assert!(list_all(&conn).unwrap().is_empty());
}

#[test]
fn slots_go_busy_held_and_free() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    upsert(&conn, &row(0, STATE_BUSY, Some("t1"))).unwrap();
    let busy = by_scope(&conn, "worktree-t1").unwrap().unwrap();
    assert_eq!(busy.state, STATE_BUSY);

    mark_held(&conn, "repo", 0, 5).unwrap();
    let held = get(&conn, "repo", 0).unwrap().unwrap();
    assert_eq!(held.state, STATE_HELD);
    assert_eq!(held.scope_id, None);
    assert_eq!(held.branch.as_deref(), Some("stabledge/t1"));

    mark_free(&conn, "repo", 0, 9).unwrap();
    let free = get(&conn, "repo", 0).unwrap().unwrap();
    assert_eq!(free.state, STATE_FREE);
    assert_eq!(free.thread_id, None);
    assert_eq!(free.last_used_at_ms, 9);
    assert_eq!(free.base.as_deref(), Some("abc"));

    set_dep_state(&conn, "repo", 0, "deps").unwrap();
    assert_eq!(get(&conn, "repo", 0).unwrap().unwrap().dep_state, "deps");
    delete(&conn, "repo", 0).unwrap();
    assert!(list_repo(&conn, "repo").unwrap().is_empty());
}

#[test]
fn deleting_a_thread_frees_only_its_held_slots() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    upsert(&conn, &row(0, STATE_HELD, Some("gone"))).unwrap();
    upsert(&conn, &row(1, STATE_BUSY, Some("gone"))).unwrap();
    upsert(&conn, &row(2, STATE_HELD, Some("other"))).unwrap();
    assert_eq!(release_thread(&conn, "gone").unwrap(), 1);
    let states: Vec<_> = list_repo(&conn, "repo")
        .unwrap()
        .into_iter()
        .map(|r| r.state)
        .collect();
    assert_eq!(states, [STATE_FREE, STATE_BUSY, STATE_HELD]);
}
