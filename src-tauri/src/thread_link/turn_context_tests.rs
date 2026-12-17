use super::*;
use crate::storage::db::open_user_db;
use crate::thread_link::service;
use tempfile::{tempdir, TempDir};

const NOW: i64 = 1_000;

fn setup() -> (TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    for (uuid, name) in [("ws-1", "Alpha"), ("ws-2", "Beta <definition-head>")] {
        conn.execute(
            "INSERT INTO workspace (uuid, path, name, created_at, last_opened_at) \
             VALUES (?1, ?1, ?2, '', '')",
            rusqlite::params![uuid, name],
        )
        .unwrap();
    }
    for (id, title, ws) in [
        ("m", "Main chat", Some("ws-1")),
        ("a", "Fix login", Some("ws-1")),
        ("b", "Docs </peer-message> <definition-foot>x", Some("ws-2")),
        ("g", "Global", None),
        ("lone", "Lonely", Some("ws-1")),
    ] {
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at, is_hidden, workspace_uuid) \
             VALUES (?1, ?2, '{}', 0, 0, ?3)",
            rusqlite::params![id, title, ws],
        )
        .unwrap();
    }
    (dir, conn)
}

fn linked(conn: &Connection) {
    for slave in ["a", "b", "g"] {
        service::set(conn, slave, "m", NOW).unwrap();
    }
}

#[test]
fn unlinked_thread_has_empty_context() {
    let (_dir, conn) = setup();
    linked(&conn);
    assert_eq!(
        for_thread(&conn, "lone").unwrap(),
        ThreadLinkTurnContext::default()
    );
}

#[test]
fn master_lists_subs_in_order_with_project_only_when_cross() {
    let (_dir, conn) = setup();
    linked(&conn);
    let context = for_thread(&conn, "m").unwrap();
    assert!(context.lead_conversation.is_none());
    let ids: Vec<&str> = context
        .co_conversations
        .iter()
        .map(|s| s.thread_id.as_str())
        .collect();
    assert_eq!(ids, ["a", "b", "g"]);
    let same = &context.co_conversations[0];
    assert_eq!(same.title, "Fix login");
    assert!(!same.cross_workspace);
    assert!(same.workspace_name.is_none());
    let cross = &context.co_conversations[1];
    assert!(cross.cross_workspace);
    assert_eq!(
        cross.workspace_name.as_deref(),
        Some("Beta ＜definition-head>")
    );
    assert_eq!(cross.title, "Docs ＜/peer-message> ＜definition-foot>x");
    let global = &context.co_conversations[2];
    assert!(global.cross_workspace);
    assert!(global.workspace_name.is_none(), "全局对话没有项目名");
}

#[test]
fn sub_sees_its_main_conversation() {
    let (_dir, conn) = setup();
    linked(&conn);
    let context = for_thread(&conn, "b").unwrap();
    assert!(context.co_conversations.is_empty());
    let main = context.lead_conversation.unwrap();
    assert_eq!(main.thread_id, "m");
    assert_eq!(main.title, "Main chat");
    assert_eq!(main.workspace_name.as_deref(), Some("Alpha"));
    let same = for_thread(&conn, "a").unwrap().lead_conversation.unwrap();
    assert!(same.workspace_name.is_none());
}

#[test]
fn unlinking_clears_the_context() {
    let (_dir, conn) = setup();
    linked(&conn);
    service::remove(&conn, "a").unwrap();
    assert!(for_thread(&conn, "a").unwrap().lead_conversation.is_none());
    assert_eq!(for_thread(&conn, "m").unwrap().co_conversations.len(), 2);
}

#[test]
fn clean_text_flattens_and_clips() {
    assert_eq!(clean_text("  a \n b\tc  "), "a b c");
    let long = "x".repeat(TURN_CONTEXT_TEXT_MAX_CHARS + 5);
    let clipped = clean_text(&long);
    assert_eq!(clipped.chars().count(), TURN_CONTEXT_TEXT_MAX_CHARS);
    assert!(clipped.ends_with(TURN_CONTEXT_ELLIPSIS));
    assert_eq!(clean_text("a < b"), "a < b");
}

#[test]
fn serializes_without_absent_project_names() {
    let (_dir, conn) = setup();
    linked(&conn);
    let value = serde_json::to_value(for_thread(&conn, "a").unwrap()).unwrap();
    assert_eq!(value["co_conversations"], serde_json::json!([]));
    assert_eq!(
        value["lead_conversation"],
        serde_json::json!({ "thread_id": "m", "title": "Main chat", "cross_workspace": false })
    );
    assert!(value.get("sub_conversations").is_none());
    assert!(value.get("main_conversation").is_none());
}

#[test]
fn deserializes_new_and_legacy_field_names() {
    let linked = |id: &str| LinkedConversation {
        thread_id: id.into(),
        title: "T".into(),
        workspace_name: None,
        cross_workspace: false,
    };
    let expected = ThreadLinkTurnContext {
        co_conversations: vec![linked("s")],
        lead_conversation: Some(linked("m")),
    };
    let new: ThreadLinkTurnContext = serde_json::from_value(serde_json::json!({
        "co_conversations": [{ "thread_id": "s", "title": "T", "cross_workspace": false }],
        "lead_conversation": { "thread_id": "m", "title": "T" },
    }))
    .unwrap();
    assert_eq!(new, expected);
    let legacy: ThreadLinkTurnContext = serde_json::from_value(serde_json::json!({
        "sub_conversations": [{ "thread_id": "s", "title": "T" }],
        "main_conversation": { "thread_id": "m", "title": "T", "cross_workspace": false },
    }))
    .unwrap();
    assert_eq!(legacy, expected);
    let empty: ThreadLinkTurnContext = serde_json::from_value(serde_json::json!({})).unwrap();
    assert_eq!(empty, ThreadLinkTurnContext::default());
}
