use super::*;
use crate::storage::db::migration::read_schema_version;
use crate::storage::db::open_user_db;
use tempfile::{tempdir, TempDir};

fn setup() -> (TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    for (id, hidden, ws) in [
        ("m", 0, Some("ws-1")),
        ("s1", 0, Some("ws-1")),
        ("s2", 0, None),
        ("m2", 0, Some("ws-2")),
        ("hidden", 1, None),
    ] {
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at, is_hidden, workspace_uuid) \
             VALUES (?1, '', '{}', 0, ?2, ?3)",
            params![id, hidden, ws],
        )
        .unwrap();
    }
    (dir, conn)
}

fn link<'a>(slave: &'a str, master: &'a str, sort_order: i64) -> NewLink<'a> {
    NewLink {
        slave_thread_id: slave,
        master_thread_id: master,
        sort_order,
        created_at_ms: sort_order * 10,
        cross_workspace: false,
    }
}

#[test]
fn migration_creates_table_and_is_idempotent() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    assert_eq!(
        read_schema_version(&conn).unwrap(),
        crate::storage::db::user_schema::USER_SCHEMA_VERSION
    );
    migrate_v60_to_v61(&conn).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), 61);
}

#[test]
fn migration_upgrades_a_v60_database() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT INTO app_meta (key, value) VALUES ('schema_version', '60');",
    )
    .unwrap();
    migrate_v60_to_v61(&conn).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), 61);
    let columns: Vec<String> = conn
        .prepare("SELECT name FROM pragma_table_info('thread_link')")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(columns, THREAD_LINK_COLUMNS);
}

#[test]
fn cross_workspace_treats_empty_as_global() {
    assert!(!is_cross_workspace(None, None));
    assert!(!is_cross_workspace(Some(""), None));
    assert!(!is_cross_workspace(Some("ws-1"), Some("ws-1")));
    assert!(is_cross_workspace(Some("ws-1"), None));
    assert!(is_cross_workspace(Some("ws-1"), Some("ws-2")));
}

#[test]
fn presence_reports_hidden_and_missing() {
    let (_dir, conn) = setup();
    let hidden = thread_presence(&conn, "hidden").unwrap().unwrap();
    assert!(hidden.hidden);
    let master = thread_presence(&conn, "m").unwrap().unwrap();
    assert_eq!(master.workspace_uuid.as_deref(), Some("ws-1"));
    assert!(thread_presence(&conn, "gone").unwrap().is_none());
}

#[test]
fn upsert_reparents_on_conflict_and_keeps_report_fields() {
    let (_dir, conn) = setup();
    upsert(&conn, &link("s1", "m", 0)).unwrap();
    upsert(&conn, &link("s2", "m", 1)).unwrap();
    assert_eq!(slave_ids(&conn, "m").unwrap(), ["s1", "s2"]);
    assert_eq!(max_sort_order(&conn, "m").unwrap(), Some(1));
    assert_eq!(max_sort_order(&conn, "m2").unwrap(), None);
    conn.execute(
        "UPDATE thread_link SET report_state = 'idle', report_seq = 3 WHERE slave_thread_id = 's1'",
        [],
    )
    .unwrap();
    upsert(&conn, &link("s1", "m2", 5)).unwrap();
    let moved = get(&conn, "s1").unwrap().unwrap();
    assert_eq!(
        (moved.master_thread_id.as_str(), moved.sort_order),
        ("m2", 5)
    );
    assert_eq!(
        (moved.report_state.as_deref(), moved.report_seq),
        (Some("idle"), 3)
    );
    assert_eq!(slave_ids(&conn, "m").unwrap(), ["s2"]);
}

#[test]
fn reparent_and_sort_order_update_in_place() {
    let (_dir, conn) = setup();
    upsert(&conn, &link("s1", "m", 0)).unwrap();
    assert_eq!(reparent(&conn, "s1", "m2", 2, true).unwrap(), 1);
    let row = get(&conn, "s1").unwrap().unwrap();
    assert_eq!(row.created_at_ms, 0);
    assert!(row.cross_workspace);
    assert_eq!(set_sort_order(&conn, "s1", 7).unwrap(), 1);
    assert_eq!(get(&conn, "s1").unwrap().unwrap().sort_order, 7);
    assert_eq!(set_sort_order(&conn, "none", 7).unwrap(), 0);
}

#[test]
fn list_returns_only_rows_with_both_ends_present() {
    let (_dir, conn) = setup();
    upsert(&conn, &link("s1", "m", 0)).unwrap();
    upsert(&conn, &link("s2", "m", 1)).unwrap();
    upsert(&conn, &link("ghost", "m", 2)).unwrap();
    upsert(&conn, &link("s2x", "gone", 0)).unwrap();
    let rows = list(&conn, None).unwrap();
    let ids: Vec<&str> = rows
        .iter()
        .map(|r| r.link.slave_thread_id.as_str())
        .collect();
    assert_eq!(ids, ["s1", "s2"]);
    assert_eq!(rows[1].slave_workspace_uuid, None);
    assert_eq!(rows[1].master_workspace_uuid.as_deref(), Some("ws-1"));
    assert_eq!(list(&conn, Some("m")).unwrap().len(), 2);
    assert!(list(&conn, Some("m2")).unwrap().is_empty());
}

#[test]
fn delete_helpers_remove_rows() {
    let (_dir, conn) = setup();
    upsert(&conn, &link("s1", "m", 0)).unwrap();
    upsert(&conn, &link("s2", "m", 1)).unwrap();
    assert_eq!(delete_slave(&conn, "s1").unwrap(), 1);
    assert_eq!(delete_master(&conn, "m").unwrap(), 1);
    assert!(list(&conn, None).unwrap().is_empty());
}

#[test]
fn deleting_a_thread_reports_affected_masters() {
    let (_dir, conn) = setup();
    upsert(&conn, &link("s1", "m", 0)).unwrap();
    upsert(&conn, &link("s2", "m2", 0)).unwrap();
    assert_eq!(delete_thread(&conn, "s1").unwrap(), ["m"]);
    assert!(get(&conn, "s1").unwrap().is_none());
    assert_eq!(delete_thread(&conn, "m2").unwrap(), ["m2"]);
    assert!(get(&conn, "s2").unwrap().is_none());
    assert!(delete_thread(&conn, "nobody").unwrap().is_empty());
}

#[test]
fn refresh_cross_workspace_reports_changed_masters_only() {
    let (_dir, conn) = setup();
    upsert(&conn, &link("s1", "m", 0)).unwrap();
    assert!(refresh_cross_workspace(&conn, "s1").unwrap().is_empty());
    conn.execute(
        "UPDATE thread SET workspace_uuid = 'ws-2' WHERE id = 's1'",
        [],
    )
    .unwrap();
    assert_eq!(refresh_cross_workspace(&conn, "s1").unwrap(), ["m"]);
    assert!(get(&conn, "s1").unwrap().unwrap().cross_workspace);
    conn.execute(
        "UPDATE thread SET workspace_uuid = 'ws-2' WHERE id = 'm'",
        [],
    )
    .unwrap();
    assert_eq!(refresh_cross_workspace(&conn, "m").unwrap(), ["m"]);
    assert!(!get(&conn, "s1").unwrap().unwrap().cross_workspace);
}
