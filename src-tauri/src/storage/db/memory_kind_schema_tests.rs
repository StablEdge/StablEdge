use super::*;
use crate::storage::db::migration::read_schema_version;

fn v49_memory_db() -> Connection {
    let conn = Connection::open_in_memory().expect("db");
    conn.execute_batch(
        "
CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO app_meta VALUES ('schema_version', '27');
CREATE TABLE memory_entry (
 id TEXT PRIMARY KEY, scope TEXT NOT NULL, workspace_uuid TEXT, text TEXT NOT NULL,
 created_at INTEGER NOT NULL, tags_json TEXT NOT NULL DEFAULT '[]',
 source TEXT NOT NULL DEFAULT 'user', source_ref TEXT, updated_at INTEGER NOT NULL DEFAULT 0
);
",
    )
    .expect("v27 fixture");
    super::super::memory_schema::migrate_v27_to_v28(&conn).expect("v28");
    super::super::memory_schema::migrate_v31_to_v32(&conn).expect("v32");
    write_schema_version(&conn, 49).expect("v49");
    conn
}

fn insert(conn: &Connection, id: &str, scope: &str, workspace: Option<&str>, text: &str, at: i64) {
    conn.execute(
        "INSERT INTO memory_entry (
            id, scope, workspace_uuid, text, created_at, tags_json, updated_at, revision
         ) VALUES (?1, ?2, ?3, ?4, ?5, '[\"tag\"]', ?5, 1)",
        params![id, scope, workspace, text, at],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO memory_entry_revision (
            entry_id, revision, scope, workspace_uuid, text, tags_json, source, created_at, updated_at
         ) VALUES (?1, 1, ?2, ?3, ?4, '[\"tag\"]', 'user', ?5, ?5)",
        params![id, scope, workspace, text, at],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO memory_entry_audit (entry_id, revision, action, scope, workspace_uuid, occurred_at)
         VALUES (?1, 1, 'append', ?2, ?3, ?4)",
        params![id, scope, workspace, at],
    )
    .unwrap();
}

fn kind_and_title(conn: &Connection, id: &str) -> (String, String) {
    conn.query_row(
        "SELECT kind, title FROM memory_entry WHERE id = ?1",
        [id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .unwrap()
}

fn count(conn: &Connection, sql: &str) -> i64 {
    conn.query_row(sql, [], |row| row.get(0)).unwrap()
}

#[test]
fn deep_boundary_is_200_chars_and_user_scope_only() {
    let conn = v49_memory_db();
    insert(&conn, "mem-at", "user", None, &"字".repeat(200), 1);
    insert(&conn, "mem-over", "user", None, &"字".repeat(201), 2);
    insert(&conn, "mem-proj", "project", Some("ws"), "短", 3);

    migrate_v49_to_v50(&conn).expect("v50");

    assert_eq!(read_schema_version(&conn).unwrap(), 50);
    assert_eq!(
        kind_and_title(&conn, "mem-at"),
        ("deep".into(), String::new())
    );
    let (kind, title) = kind_and_title(&conn, "mem-over");
    assert_eq!(kind, "experience");
    assert_eq!(title, "字".repeat(30));
    assert_eq!(
        kind_and_title(&conn, "mem-proj"),
        ("experience".into(), "短".into())
    );
}

#[test]
fn deep_entry_budget_keeps_oldest_twenty() {
    let conn = v49_memory_db();
    for index in 0..21 {
        insert(&conn, &format!("mem-{index:02}"), "user", None, "x", index);
    }

    migrate_v49_to_v50(&conn).expect("v50");

    assert_eq!(kind_and_title(&conn, "mem-19").0, "deep");
    assert_eq!(
        kind_and_title(&conn, "mem-20"),
        ("experience".into(), "x".into())
    );
}

#[test]
fn deep_char_budget_allows_exactly_1500() {
    let conn = v49_memory_db();
    for index in 0..7 {
        insert(
            &conn,
            &format!("mem-{index}"),
            "user",
            None,
            &"a".repeat(200),
            index,
        );
    }
    insert(&conn, "mem-fill", "user", None, &"b".repeat(100), 10);
    insert(&conn, "mem-extra", "user", None, "c", 11);

    migrate_v49_to_v50(&conn).expect("v50");

    assert_eq!(kind_and_title(&conn, "mem-fill").0, "deep");
    assert_eq!(kind_and_title(&conn, "mem-extra").0, "experience");
}

#[test]
fn migration_keeps_content_and_appends_revision_and_audit() {
    let conn = v49_memory_db();
    insert(&conn, "mem-live", "project", Some("ws"), "## 经验\n正文", 1);
    insert(&conn, "mem-gone", "user", None, "已删", 2);
    conn.execute(
        "UPDATE memory_entry SET deleted_at = 9 WHERE id = 'mem-gone'",
        [],
    )
    .unwrap();
    let before: Vec<(String, String, i64, Option<i64>)> = snapshot(&conn);
    let audit_before = count(&conn, "SELECT COUNT(*) FROM memory_entry_audit");

    migrate_v49_to_v50(&conn).expect("v50");

    assert_eq!(snapshot(&conn), before);
    assert_eq!(
        count(&conn, "SELECT COUNT(*) FROM memory_entry_audit"),
        audit_before + 1
    );
    assert_eq!(
        kind_and_title(&conn, "mem-gone"),
        ("experience".into(), String::new())
    );
    assert_eq!(
        count(
            &conn,
            "SELECT revision FROM memory_entry WHERE id = 'mem-gone'"
        ),
        1
    );
    let (revision, title): (i64, String) = conn
        .query_row(
            "SELECT revision, title FROM memory_entry_revision
             WHERE entry_id = 'mem-live' ORDER BY revision DESC LIMIT 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!((revision, title.as_str()), (2, "经验"));
    assert_eq!(
        count(
            &conn,
            "SELECT COUNT(*) FROM memory_entry_audit
             WHERE entry_id = 'mem-live' AND action = 'migrate' AND revision = 2"
        ),
        1
    );
}

#[test]
fn rerun_is_idempotent() {
    let conn = v49_memory_db();
    insert(&conn, "mem-a", "user", None, "偏好", 1);
    insert(&conn, "mem-b", "project", Some("ws"), "经验", 2);
    migrate_v49_to_v50(&conn).expect("first");
    let audit = count(&conn, "SELECT COUNT(*) FROM memory_entry_audit");
    let revisions = count(&conn, "SELECT SUM(revision) FROM memory_entry");

    migrate_v49_to_v50(&conn).expect("second");

    assert_eq!(
        count(&conn, "SELECT COUNT(*) FROM memory_entry_audit"),
        audit
    );
    assert_eq!(
        count(&conn, "SELECT SUM(revision) FROM memory_entry"),
        revisions
    );
}

#[test]
fn fts_matches_title_and_text_and_snippet_still_reads_text() {
    let conn = v49_memory_db();
    insert(
        &conn,
        "mem-a",
        "project",
        Some("ws"),
        "pasteboard 踩坑\nartboard body",
        1,
    );
    insert(
        &conn,
        "mem-del",
        "project",
        Some("ws"),
        "pasteboard removed",
        2,
    );
    conn.execute(
        "UPDATE memory_entry SET deleted_at = 3 WHERE id = 'mem-del'",
        [],
    )
    .unwrap();

    migrate_v49_to_v50(&conn).expect("v50");

    let by_title = count(
        &conn,
        "SELECT COUNT(*) FROM memory_entry_fts WHERE memory_entry_fts MATCH 'title:pasteboard'",
    );
    assert_eq!(by_title, 1);
    let snippet: String = conn
        .query_row(
            "SELECT snippet(memory_entry_fts, 1, '[', ']', '…', 8) FROM memory_entry_fts
             WHERE memory_entry_fts MATCH 'artboard'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(snippet.contains("[artboard]"), "{snippet}");
}

#[test]
fn rebuilt_audit_accepts_promote_and_keeps_receipt_uniqueness() {
    let conn = v49_memory_db();
    insert(&conn, "mem-a", "user", None, "偏好", 1);
    migrate_v49_to_v50(&conn).expect("v50");

    let insert_audit = |action: &str, receipt: &str| {
        conn.execute(
            "INSERT INTO memory_entry_audit (
                entry_id, revision, action, scope, occurred_at, approval_receipt_id
             ) VALUES ('mem-a', 3, ?1, 'user', 5, ?2)",
            params![action, receipt],
        )
    };
    insert_audit("promote", "r1").expect("promote allowed");
    insert_audit("demote", "r2").expect("demote allowed");
    assert!(
        insert_audit("demote", "r1").is_err(),
        "receipt must stay single-use"
    );
    assert!(
        insert_audit("bogus", "r3").is_err(),
        "unknown action rejected"
    );
}

#[test]
fn failure_rolls_back_to_v49() {
    let conn = v49_memory_db();
    insert(&conn, "mem-a", "user", None, "偏好", 1);
    conn.execute_batch("CREATE TABLE memory_entry_audit_v50 (x INTEGER);")
        .unwrap();

    assert!(migrate_v49_to_v50(&conn).is_err());

    assert_eq!(read_schema_version(&conn).unwrap(), 49);
    assert_eq!(
        count(
            &conn,
            "SELECT COUNT(*) FROM pragma_table_info('memory_entry') WHERE name = 'kind'"
        ),
        0
    );
}

fn snapshot(conn: &Connection) -> Vec<(String, String, i64, Option<i64>)> {
    let mut stmt = conn
        .prepare("SELECT text, tags_json, created_at, deleted_at FROM memory_entry ORDER BY id")
        .unwrap();
    stmt.query_map([], |row| {
        Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
    })
    .unwrap()
    .collect::<rusqlite::Result<Vec<_>>>()
    .unwrap()
}
