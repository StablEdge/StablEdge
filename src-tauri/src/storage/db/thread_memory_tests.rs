use super::*;
use crate::storage::db::migration::read_schema_version;
use crate::storage::db::open_user_db;
use tempfile::tempdir;

fn row(id: &str, thread_id: &str, created_at_ms: i64) -> ThreadMemoryRow {
    ThreadMemoryRow {
        id: id.into(),
        thread_id: thread_id.into(),
        text: format!("text of {id}"),
        revision: 1,
        created_at_ms,
        updated_at_ms: created_at_ms,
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
    migrate_v57_to_v58(&conn).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), 58);
}

#[test]
fn list_is_per_thread_in_write_order() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert(&conn, &row("tm-2", "a", 20)).unwrap();
    insert(&conn, &row("tm-1", "a", 10)).unwrap();
    insert(&conn, &row("tm-3", "b", 5)).unwrap();
    let ids: Vec<String> = list(&conn, "a")
        .unwrap()
        .into_iter()
        .map(|r| r.id)
        .collect();
    assert_eq!(ids, ["tm-1", "tm-2"]);
    assert_eq!(list(&conn, "b").unwrap().len(), 1);
    assert!(list(&conn, "c").unwrap().is_empty());
}

#[test]
fn update_and_delete_check_thread_and_revision() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert(&conn, &row("tm-1", "a", 10)).unwrap();
    assert!(!update_text(&conn, "b", "tm-1", 1, "x", 11).unwrap());
    assert!(!update_text(&conn, "a", "tm-1", 2, "x", 11).unwrap());
    assert!(update_text(&conn, "a", "tm-1", 1, "x", 11).unwrap());
    let updated = &list(&conn, "a").unwrap()[0];
    assert_eq!((updated.text.as_str(), updated.revision), ("x", 2));
    assert!(!delete(&conn, "b", "tm-1", 2).unwrap());
    assert!(!delete(&conn, "a", "tm-1", 1).unwrap());
    assert!(delete(&conn, "a", "tm-1", 2).unwrap());
    assert!(list(&conn, "a").unwrap().is_empty());
}

#[test]
fn deleting_a_conversation_drops_only_its_entries() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert(&conn, &row("tm-1", "a", 10)).unwrap();
    insert(&conn, &row("tm-2", "a", 11)).unwrap();
    insert(&conn, &row("tm-3", "b", 12)).unwrap();
    assert_eq!(delete_thread(&conn, "a").unwrap(), 2);
    assert!(list(&conn, "a").unwrap().is_empty());
    assert_eq!(list(&conn, "b").unwrap().len(), 1);
}
