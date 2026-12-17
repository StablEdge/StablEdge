//! 已归档对话列表：只列有归档时间的可见对话，最近归档的在前，按上限截断。

use super::*;
use crate::storage::db::open_user_db;
use tempfile::tempdir;

fn insert(conn: &Connection, id: &str, archived_at: Option<i64>, hidden: bool) {
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden, archived_at) \
         VALUES (?1, ?1, '{}', 1, 1, ?2, ?3)",
        rusqlite::params![id, i64::from(hidden), archived_at],
    )
    .unwrap();
}

#[test]
fn lists_visible_archived_threads_newest_first() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    insert(&conn, "old", Some(10), false);
    insert(&conn, "new", Some(30), false);
    insert(&conn, "live", None, false);
    insert(&conn, "hidden", Some(40), true);
    let rows = archived_rows(&conn, 10).unwrap();
    let ids: Vec<&str> = rows.iter().map(|row| row.id.as_str()).collect();
    assert_eq!(ids, ["new", "old"]);
    assert_eq!(rows[0].archived_at, Some(30));
}

#[test]
fn list_stops_at_the_limit() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    for (index, id) in ["a", "b", "c"].iter().enumerate() {
        insert(&conn, id, Some(index as i64 + 1), false);
    }
    let rows = archived_rows(&conn, 2).unwrap();
    let ids: Vec<&str> = rows.iter().map(|row| row.id.as_str()).collect();
    assert_eq!(ids, ["c", "b"]);
}
