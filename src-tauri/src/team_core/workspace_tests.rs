use super::*;
use tempfile::tempdir;

fn seed(conn: &Connection, ws: Option<&str>) {
    for uuid in ["ws-a", "ws-b"] {
        conn.execute(
            "INSERT INTO workspace (uuid, path, name, created_at, last_opened_at) \
             VALUES (?1, ?1, ?1, '1', '1')",
            [uuid],
        )
        .unwrap();
    }
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden, msg_count, workspace_uuid) \
         VALUES ('office-1', 'T', '{}', '1', 1, 1, 4, ?1)",
        [ws],
    )
    .unwrap();
    if let Some(ws) = ws {
        conn.execute(
            "INSERT INTO workspace_thread (workspace_uuid, thread_id) VALUES (?1, 'office-1')",
            [ws],
        )
        .unwrap();
    }
}

fn binding(conn: &Connection) -> (Option<String>, Vec<String>) {
    let column = conn
        .query_row(
            "SELECT workspace_uuid FROM thread WHERE id = 'office-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let mut stmt = conn
        .prepare("SELECT workspace_uuid FROM workspace_thread WHERE thread_id = 'office-1'")
        .unwrap();
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    (column, rows)
}

#[test]
fn office_with_messages_still_moves() {
    let root = tempdir().unwrap();
    let mut conn = open_user_db(root.path()).unwrap();
    seed(&conn, Some("ws-a"));
    let previous = move_thread_workspace(&mut conn, "office-1", Some("ws-b")).unwrap();
    assert_eq!(previous.as_deref(), Some("ws-a"));
    assert_eq!(binding(&conn), (Some("ws-b".into()), vec!["ws-b".into()]));
    let previous = move_thread_workspace(&mut conn, "office-1", None).unwrap();
    assert_eq!(previous.as_deref(), Some("ws-b"));
    assert_eq!(binding(&conn), (None, vec![]));
}

#[test]
fn same_project_is_a_no_op() {
    let root = tempdir().unwrap();
    let mut conn = open_user_db(root.path()).unwrap();
    seed(&conn, Some("ws-a"));
    let previous = move_thread_workspace(&mut conn, "office-1", Some("ws-a")).unwrap();
    assert_eq!(previous.as_deref(), Some("ws-a"));
    assert_eq!(binding(&conn), (Some("ws-a".into()), vec!["ws-a".into()]));
}

#[test]
fn unknown_project_or_thread_is_rejected_without_writing() {
    let root = tempdir().unwrap();
    let mut conn = open_user_db(root.path()).unwrap();
    seed(&conn, Some("ws-a"));
    let err = move_thread_workspace(&mut conn, "office-1", Some("ws-missing")).unwrap_err();
    assert_eq!(err.code, TEAM_WORKSPACE_NOT_FOUND);
    assert_eq!(binding(&conn), (Some("ws-a".into()), vec!["ws-a".into()]));
    let err = move_thread_workspace(&mut conn, "nope", None).unwrap_err();
    assert_eq!(err.code, TEAM_CONVERSATION_NOT_FOUND);
}
