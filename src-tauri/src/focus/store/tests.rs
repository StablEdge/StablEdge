use super::*;
use tempfile::tempdir;

fn fresh() -> (tempfile::TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open(dir.path()).unwrap();
    (dir, conn)
}

#[test]
fn empty_database_is_created_at_the_current_version() {
    let (dir, conn) = fresh();
    assert_eq!(read_version(&conn).unwrap(), FOCUS_SCHEMA_VERSION);
    assert!(dir.path().join(FOCUS_DB_FILE).is_file());
    assert!(list_configs(&conn).unwrap().is_empty());
    assert!(list_versions(&conn).unwrap().is_empty());
}

#[test]
fn reopening_keeps_rows_and_does_not_rerun_migrations() {
    let dir = tempdir().unwrap();
    {
        let conn = open(dir.path()).unwrap();
        put_config(&conn, "t1", r#"{"targets":[]}"#, "盯着终端", 1).unwrap();
        record_version(&conn, "t1", "盯着终端", "{}", 2).unwrap();
    }
    let conn = open(dir.path()).unwrap();
    assert_eq!(list_configs(&conn).unwrap()[0].draft_prompt, "盯着终端");
    assert_eq!(list_versions(&conn).unwrap().len(), 1);
}

#[test]
fn a_database_from_a_newer_app_is_refused_untouched() {
    let dir = tempdir().unwrap();
    {
        let conn = open(dir.path()).unwrap();
        put_config(&conn, "t1", "{}", "keep me", 1).unwrap();
        conn.execute(
            "UPDATE app_meta SET value = '99' WHERE key = 'schema_version'",
            [],
        )
        .unwrap();
    }
    let error = open(dir.path()).unwrap_err();
    assert!(error.contains("99"));
    let raw = Connection::open(dir.path().join(FOCUS_DB_FILE)).unwrap();
    let draft: String = raw
        .query_row("SELECT draft_prompt FROM focus_config", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(draft, "keep me");
}

#[test]
fn put_config_upserts_one_row_per_conversation() {
    let (_dir, conn) = fresh();
    put_config(&conn, "t1", "{\"a\":1}", "first", 1).unwrap();
    put_config(&conn, "t1", "{\"a\":2}", "second", 2).unwrap();
    put_config(&conn, "t2", "{}", "", 3).unwrap();
    let configs = list_configs(&conn).unwrap();
    assert_eq!(configs.len(), 2);
    assert_eq!(configs[0].thread_key, "t2");
    assert_eq!(configs[1].config_json, "{\"a\":2}");
    assert_eq!(configs[1].draft_prompt, "second");
}

#[test]
fn identical_consecutive_versions_are_not_recorded_twice() {
    let (_dir, conn) = fresh();
    assert!(record_version(&conn, "t1", "p", "{}", 1).unwrap().is_some());
    assert!(record_version(&conn, "t1", "p", "{}", 2).unwrap().is_none());
    assert!(record_version(&conn, "t1", "p", "{\"x\":1}", 3)
        .unwrap()
        .is_some());
    assert!(record_version(&conn, "t2", "p", "{}", 4).unwrap().is_some());
    let versions = list_versions(&conn).unwrap();
    assert_eq!(
        versions
            .iter()
            .map(|v| (v.thread_key.as_str(), v.created_at))
            .collect::<Vec<_>>(),
        vec![("t2", 4), ("t1", 3), ("t1", 1)]
    );
}

#[test]
fn moving_a_draft_carries_its_config_and_versions() {
    let (_dir, mut conn) = fresh();
    put_config(&conn, "__draft__", "{\"d\":1}", "draft text", 1).unwrap();
    record_version(&conn, "__draft__", "p", "{}", 2).unwrap();
    move_thread(&mut conn, "__draft__", "t9", 3).unwrap();
    let configs = list_configs(&conn).unwrap();
    assert_eq!(configs.len(), 1);
    assert_eq!(configs[0].thread_key, "t9");
    assert_eq!(configs[0].draft_prompt, "draft text");
    assert_eq!(list_versions(&conn).unwrap()[0].thread_key, "t9");
}

#[test]
fn moving_onto_an_existing_config_keeps_the_target() {
    let (_dir, mut conn) = fresh();
    put_config(&conn, "__draft__", "{\"d\":1}", "draft", 1).unwrap();
    put_config(&conn, "t9", "{\"t\":1}", "mine", 1).unwrap();
    move_thread(&mut conn, "__draft__", "t9", 2).unwrap();
    let configs = list_configs(&conn).unwrap();
    assert_eq!(configs.len(), 1);
    assert_eq!(configs[0].draft_prompt, "mine");
}

#[test]
fn oversized_text_and_bad_keys_are_rejected() {
    let (_dir, conn) = fresh();
    let huge = "x".repeat(MAX_TEXT_BYTES + 1);
    assert!(put_config(&conn, "t1", &huge, "", 1).is_err());
    assert!(record_version(&conn, "t1", &huge, "{}", 1).is_err());
    assert!(put_config(&conn, "", "{}", "", 1).is_err());
}

#[test]
fn versions_can_be_deleted() {
    let (_dir, conn) = fresh();
    let version = record_version(&conn, "t1", "p", "{}", 1).unwrap().unwrap();
    assert!(delete_version(&conn, &version.id).unwrap());
    assert!(!delete_version(&conn, &version.id).unwrap());
    assert!(list_versions(&conn).unwrap().is_empty());
}
