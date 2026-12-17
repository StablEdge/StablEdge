//! 对话归档读写：changed 语义、隐藏线程跳过、状态不变不改时间、整行写入不清归档、读路径带出归档时间。

use super::super::{get_thread, list_threads, set_thread_hidden, update_thread, upsert_thread};
use super::*;
use crate::storage::db::open_user_db;
use tempfile::tempdir;

const ARCHIVED_AT: i64 = 1_700_000_000_000;
const LATER: i64 = ARCHIVED_AT + 60_000;

fn insert(conn: &Connection, id: &str) {
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at) VALUES (?1, ?1, '{}', 1, 1)",
        [id],
    )
    .unwrap();
}

fn ids(raw: &[&str]) -> Vec<String> {
    raw.iter().map(|id| (*id).to_owned()).collect()
}

fn stored(conn: &Connection, id: &str) -> Option<i64> {
    thread_archived_at(conn, id)
        .unwrap()
        .expect("thread exists")
}

#[test]
fn archive_reports_only_rows_that_changed() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    insert(&conn, "a");
    insert(&conn, "b");

    let changed = set_threads_archived(&conn, &ids(&["a", "missing", "b", "a"]), Some(ARCHIVED_AT));

    assert_eq!(changed.unwrap(), ids(&["a", "b"]));
    assert_eq!(stored(&conn, "a"), Some(ARCHIVED_AT));
    assert_eq!(stored(&conn, "b"), Some(ARCHIVED_AT));
}

#[test]
fn hidden_threads_are_skipped() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    insert(&conn, "subagent-x");
    set_thread_hidden(&conn, "subagent-x", true).unwrap();

    let changed = set_threads_archived(&conn, &ids(&["subagent-x"]), Some(ARCHIVED_AT)).unwrap();

    assert!(changed.is_empty());
    assert_eq!(stored(&conn, "subagent-x"), None);
}

#[test]
fn unchanged_state_keeps_the_original_time() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    insert(&conn, "a");
    set_threads_archived(&conn, &ids(&["a"]), Some(ARCHIVED_AT)).unwrap();

    let again = set_threads_archived(&conn, &ids(&["a"]), Some(LATER)).unwrap();
    assert!(again.is_empty());
    assert_eq!(stored(&conn, "a"), Some(ARCHIVED_AT));

    let restored = set_threads_archived(&conn, &ids(&["a"]), None).unwrap();
    assert_eq!(restored, ids(&["a"]));
    assert_eq!(stored(&conn, "a"), None);
    assert!(set_threads_archived(&conn, &ids(&["a"]), None)
        .unwrap()
        .is_empty());
}

#[test]
fn empty_input_changes_nothing() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    assert!(set_threads_archived(&conn, &[], Some(ARCHIVED_AT))
        .unwrap()
        .is_empty());
}

#[test]
fn archived_at_lookup_distinguishes_missing_from_unarchived() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    insert(&conn, "a");
    assert_eq!(thread_archived_at(&conn, "missing").unwrap(), None);
    assert_eq!(thread_archived_at(&conn, "a").unwrap(), Some(None));
}

/// `upsert_thread` 的 INSERT / ON CONFLICT 都不碰 `archived_at`：整行写回（入参里是 `None`）不清归档。
#[test]
fn upsert_and_update_keep_the_archived_at_value() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    insert(&conn, "a");
    set_threads_archived(&conn, &ids(&["a"]), Some(ARCHIVED_AT)).unwrap();

    let mut thread = get_thread(&conn, "a").unwrap().unwrap();
    assert_eq!(thread.archived_at, Some(ARCHIVED_AT));
    thread.title = "renamed".into();
    thread.archived_at = None;
    upsert_thread(&conn, &thread).unwrap();
    assert_eq!(stored(&conn, "a"), Some(ARCHIVED_AT));

    let patch = super::super::ThreadUpdatePatch {
        title: Some("again".into()),
        ..Default::default()
    };
    update_thread(&conn, "a", patch).unwrap();
    assert_eq!(stored(&conn, "a"), Some(ARCHIVED_AT));
}

#[test]
fn list_and_get_return_archived_threads_with_their_time() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    insert(&conn, "a");
    insert(&conn, "b");
    set_threads_archived(&conn, &ids(&["a"]), Some(ARCHIVED_AT)).unwrap();

    let listed = list_threads(&conn).unwrap();
    let archived = listed.iter().find(|thread| thread.id == "a").unwrap();
    let active = listed.iter().find(|thread| thread.id == "b").unwrap();
    assert_eq!(archived.archived_at, Some(ARCHIVED_AT));
    assert_eq!(active.archived_at, None);
    assert_eq!(
        get_thread(&conn, "a").unwrap().unwrap().archived_at,
        Some(ARCHIVED_AT)
    );
}
