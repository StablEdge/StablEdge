use super::*;
use crate::storage::db::constants::TABLE_MEMORY_ENTRY;
use crate::storage::db::open_user_db;
use rusqlite::params;
use tempfile::tempdir;

#[test]
fn read_returns_deep_text_and_capped_experience_catalog() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    let insert = |id: &str, kind: &str, title: &str, text: &str, at: i64| {
        conn.execute(
            "INSERT INTO memory_entry (id,scope,workspace_uuid,text,created_at,updated_at,kind,title)
             VALUES (?1,'project','ws-1',?2,?3,?3,?4,?5)",
            params![id, text, at, kind, title],
        )
        .unwrap();
    };
    insert("mem-deep0002", "deep", "", "second", 2);
    insert("mem-deep0001", "deep", "", "first", 1);
    for index in 0..35 {
        insert(
            &format!("mem-exp{index:05}"),
            "experience",
            &format!("t{index}"),
            "body",
            100 + index,
        );
    }
    conn.execute(
        "UPDATE memory_entry SET deleted_at=1 WHERE id='mem-exp00034'",
        [],
    )
    .unwrap();

    let read = read_memory(&conn, MEMORY_SCOPE_PROJECT, Some("ws-1")).unwrap();

    let deep: Vec<&str> = read.deep.iter().map(|item| item.text.as_str()).collect();
    assert_eq!(deep, ["first", "second"]);
    assert_eq!(read.experience_total, 34);
    assert_eq!(read.experience_catalog.len(), 30);
    assert_eq!(read.experience_catalog[0].title, "t33");
    assert_eq!(read.experience_catalog[0].short_id, "exp00033");
    assert!(read_memory(&conn, MEMORY_SCOPE_USER, None)
        .unwrap()
        .is_empty());
}

#[test]
fn resolve_workspace_by_scope() {
    assert_eq!(
        resolve_memory_workspace(MEMORY_SCOPE_USER, None).unwrap(),
        None
    );
    assert_eq!(
        resolve_memory_workspace(MEMORY_SCOPE_PROJECT, Some("ws-1")).unwrap(),
        Some("ws-1")
    );
    assert!(resolve_memory_workspace(MEMORY_SCOPE_PROJECT, None).is_err());
}

#[test]
fn imports_legacy_markdown_once() {
    let dir = tempdir().unwrap();
    let memory_dir = memory_dir(dir.path());
    std::fs::create_dir_all(&memory_dir).unwrap();
    std::fs::write(memory_dir.join(MEMORY_USER_FILE), "legacy user").unwrap();
    std::fs::write(memory_dir.join("ws-1.md"), "legacy project").unwrap();
    let conn = open_user_db(dir.path()).unwrap();

    import_legacy_markdown(&conn, dir.path()).unwrap();
    import_legacy_markdown(&conn, dir.path()).unwrap();

    let user = read_memory(&conn, MEMORY_SCOPE_USER, None).unwrap();
    let project = read_memory(&conn, MEMORY_SCOPE_PROJECT, Some("ws-1")).unwrap();
    assert_eq!(user.experience_total, 1);
    assert_eq!(user.experience_catalog[0].title, "legacy user");
    assert_eq!(project.experience_total, 1);
    assert_eq!(project.experience_catalog[0].title, "legacy project");
    let count: i64 = conn
        .query_row(
            &format!("SELECT COUNT(*) FROM {TABLE_MEMORY_ENTRY}"),
            params![],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 2);
    let related: (i64, i64, i64, i64) = conn
        .query_row(
            "SELECT
                (SELECT COUNT(*) FROM memory_entry_revision),
                (SELECT COUNT(*) FROM memory_entry_fts),
                (SELECT COUNT(*) FROM memory_entry_audit WHERE action='import'),
                (SELECT COUNT(*) FROM memory_import)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(
        related,
        (2, 2, 2, 2),
        "entry, revision, FTS, audit and import marker must commit together"
    );
}
