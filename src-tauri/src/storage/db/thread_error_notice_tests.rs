use super::*;
use crate::storage::db::migration::read_schema_version;
use crate::storage::db::open_user_db;
use tempfile::tempdir;

fn insert_thread(conn: &Connection, id: &str) {
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden) \
         VALUES (?1, ?1, '{}', '100', 100, 0)",
        [id],
    )
    .unwrap();
}

fn row(thread_id: &str, code: &str, at: i64) -> ThreadErrorNoticeRow {
    ThreadErrorNoticeRow {
        thread_id: thread_id.into(),
        stream_id: "stream-1".into(),
        code: code.into(),
        report_json: format!(r#"{{"time":"t","code":"{code}","known":false}}"#),
        created_at_ms: at,
        updated_at_ms: at,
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
    migrate_v62_to_v63(&conn).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), 63);
    // 「最高一步」守护已挪到 v64 `skill_bundle_tests::skill_bundle_is_the_latest_user_schema_step`。
    assert_eq!(
        SCHEMA_VERSION_THREAD_ERROR_NOTICE + 1,
        crate::storage::db::skill_bundle::SCHEMA_VERSION_SKILL_BUNDLE
    );
    let columns: Vec<String> = conn
        .prepare("PRAGMA table_info(thread_error_notice)")
        .unwrap()
        .query_map([], |r| r.get(1))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(columns, THREAD_ERROR_NOTICE_COLUMNS);
}

#[test]
fn upsert_overwrites_and_keeps_report_verbatim() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert_thread(&conn, "a");
    assert!(upsert(&conn, &row("a", "FIRST", 10)).unwrap());
    assert!(upsert(&conn, &row("a", "SECOND", 20)).unwrap());
    let stored = get(&conn, "a").unwrap().expect("row");
    assert_eq!(stored.code, "SECOND");
    assert_eq!(stored.report_json, row("a", "SECOND", 20).report_json);
    assert_eq!(stored.updated_at_ms, 20);
}

#[test]
fn upsert_skips_missing_thread() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    assert!(!upsert(&conn, &row("ghost", "X", 1)).unwrap());
    assert!(get(&conn, "ghost").unwrap().is_none());
}

#[test]
fn clear_and_delete_thread_remove_only_that_thread() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert_thread(&conn, "a");
    insert_thread(&conn, "b");
    upsert(&conn, &row("a", "X", 1)).unwrap();
    upsert(&conn, &row("b", "Y", 1)).unwrap();
    assert!(clear(&conn, "a").unwrap());
    assert!(!clear(&conn, "a").unwrap());
    assert!(get(&conn, "b").unwrap().is_some());
    assert_eq!(delete_thread(&conn, "b").unwrap(), 1);
    assert!(get(&conn, "b").unwrap().is_none());
}
