//! status 扩展事实：清单进度口径、最后回复摘要（后 200 字符）与进度话判定、未收到回复的跨对话消息、扫描预算。

use super::*;
use crate::storage::db::peer_message::{self, PeerMessageRow, STATUS_QUEUED};
use crate::storage::db::{open_user_db, thread_content};
use rusqlite::params;
use serde_json::json;
use tempfile::{tempdir, TempDir};

const THREAD: &str = "t";

fn db() -> (TempDir, Connection) {
    let dir = tempdir().expect("tempdir");
    let conn = open_user_db(dir.path()).expect("user db");
    for id in [THREAD, "peer-a", "peer-b"] {
        add_thread(&conn, id);
    }
    (dir, conn)
}

fn add_thread(conn: &Connection, id: &str) {
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden, workspace_uuid) \
         VALUES (?1, ?1, '{}', '100', 100, 0, 'ws')",
        params![id],
    )
    .expect("thread fixture");
}

fn todo_segment(seq: i64, todos: Value) -> Value {
    json!({"id": format!("todo-{seq}"), "seqNo": seq, "segType": "todo_list", "content": "",
           "createdAt": 7, "metadata": {"todos": todos}})
}

fn todo(content: &str, active_form: &str, status: &str) -> Value {
    json!({"id": content, "content": content, "activeForm": active_form, "status": status})
}

#[test]
fn tail_summary_keeps_short_text_and_cuts_long_text_by_chars() {
    assert_eq!(tail_summary("  短回复  "), "短回复");
    let exact = "字".repeat(LAST_REPLY_SUMMARY_CHARS);
    assert_eq!(tail_summary(&exact), exact);
    // 代理对字符（UTF-16 里占两个单元）按一个字符计，不会被切开。
    let long = format!("开头{}结论😀", "中".repeat(LAST_REPLY_SUMMARY_CHARS));
    let summary = tail_summary(&long);
    assert!(summary.starts_with(SUMMARY_ELLIPSIS));
    assert!(summary.ends_with("结论😀"));
    assert_eq!(
        summary.chars().count(),
        LAST_REPLY_SUMMARY_CHARS + SUMMARY_ELLIPSIS.chars().count()
    );
    assert!(!summary.contains("开头"));
}

#[test]
fn todo_progress_matches_marker_rules() {
    let active = todo_facts(&todo_segment(
        1,
        json!([
            todo("read", "reading", "completed"),
            todo("test", "writing tests", "in_progress"),
            todo("commit", "committing", "pending"),
        ]),
    ))
    .expect("todo");
    assert_eq!((active.index, active.total, active.done), (2, 3, 1));
    assert_eq!(active.current.as_deref(), Some("writing tests"));
    assert_eq!(active.status, TODO_IN_PROGRESS);
    assert_eq!(active.at_ms, Some(7));

    let pending = json!([
        todo("read", "reading", "completed"),
        todo("commit", "committing", "pending"),
    ]);
    let pending = todo_facts(&todo_segment(1, pending)).expect("todo");
    assert_eq!(pending.index, 2);
    assert_eq!(pending.current.as_deref(), Some("commit"));
    assert_eq!(pending.status, TODO_PENDING);

    let done = json!([todo("read", "", "completed")]);
    let done = todo_facts(&todo_segment(1, done)).expect("todo");
    assert_eq!((done.index, done.total, done.done), (1, 1, 1));
    assert!(done.current.is_none());
    assert_eq!(done.status, TODO_COMPLETED);

    let blank = json!([todo(" ", "", "pending")]);
    assert!(todo_facts(&todo_segment(1, blank)).is_none());
    assert!(todo_facts(&json!({"segType": "todo_list"})).is_none());
}

#[test]
fn finds_latest_todo_and_last_reply() {
    let (_dir, conn) = db();
    let long_reply = format!("{}最终结论", "过程".repeat(LAST_REPLY_SUMMARY_CHARS));
    let segments = vec![
        json!({"id": "u0", "seqNo": 1, "turnId": "u-0", "segType": "user", "content": "开始"}),
        todo_segment(2, json!([todo("old", "", "pending")])),
        json!({"id": "a0", "seqNo": 3, "turnId": "a-0", "segType": "assistant_final", "content": "旧回答"}),
        todo_segment(4, json!([todo("new", "doing new", "in_progress")])),
        json!({"id": "a1", "seqNo": 5, "turnId": "a-0", "segType": "assistant_final",
               "content": long_reply, "createdAt": 1_700}),
        json!({"id": "u1", "seqNo": 6, "turnId": "u-1", "segType": "user", "content": "追问"}),
    ];
    thread_content::write_segments(&conn, THREAD, &segments).expect("segments");
    let extras = status_extras(&conn, THREAD).expect("extras");
    let todo = extras.todo.expect("todo");
    assert_eq!(todo.current.as_deref(), Some("doing new"));
    let reply = extras.last_reply.expect("reply");
    assert_eq!(reply.segment_id, "a1");
    assert_eq!(reply.index, 4);
    assert_eq!(reply.kind, REPLY_KIND_FINAL);
    assert_eq!(reply.at_ms, Some(1_700));
    assert!(reply.summary.starts_with(SUMMARY_ELLIPSIS));
    assert!(reply.summary.ends_with("最终结论"));
    assert!(extras.peer_replies.is_empty());
}

#[test]
fn reply_before_tool_call_is_progress() {
    let (_dir, conn) = db();
    let segments = vec![
        json!({"id": "u1", "seqNo": 1, "turnId": "u-1", "segType": "user", "content": "去做"}),
        json!({"id": "a1", "seqNo": 2, "turnId": "a-1", "segType": "assistant_final",
               "content": "我先看看代码。", "modelIterationId": "it1"}),
        json!({"id": "c1", "seqNo": 3, "turnId": "a-1", "segType": "tool_call",
               "content": "{}", "modelIterationId": "it1"}),
        json!({"id": "r1", "seqNo": 4, "turnId": "a-1", "segType": "tool_result",
               "content": "ok", "modelIterationId": "it1"}),
    ];
    thread_content::write_segments(&conn, THREAD, &segments).expect("segments");
    let reply = status_extras(&conn, THREAD)
        .expect("extras")
        .last_reply
        .expect("reply");
    assert_eq!(reply.segment_id, "a1");
    assert_eq!(reply.kind, REPLY_KIND_PROGRESS);
    assert_eq!(reply.summary, "我先看看代码。");
}

#[test]
fn scan_stops_at_row_budget() {
    let (_dir, conn) = db();
    let early = json!({"id": "a0", "segType": "assistant_final", "content": "early"});
    let filler = (0..STATUS_SCAN_BUDGET.rows)
        .map(|n| json!({"id": format!("r{n}"), "segType": "tool_result", "content": "x"}));
    let segments: Vec<Value> = std::iter::once(early).chain(filler).collect();
    thread_content::write_segments(&conn, THREAD, &segments).expect("segments");
    let extras = status_extras(&conn, THREAD).expect("extras");
    assert!(extras.last_reply.is_none());
    assert!(extras.todo.is_none());
}

#[test]
fn thread_without_rows_has_no_extras() {
    let (_dir, conn) = db();
    assert_eq!(
        status_extras(&conn, THREAD).expect("extras"),
        StatusExtras::default()
    );
}

fn message(id: &str, to: &str, in_reply_to: Option<&str>, created_at_ms: i64) -> PeerMessageRow {
    PeerMessageRow {
        id: id.into(),
        chain_id: format!("chain-{id}"),
        from_thread_id: THREAD.into(),
        from_title: THREAD.into(),
        from_workspace_uuid: Some("ws".into()),
        to_thread_id: to.into(),
        in_reply_to: in_reply_to.map(str::to_owned),
        hop: 0,
        body: "在吗".into(),
        status: STATUS_QUEUED.into(),
        claim_id: None,
        lease_until_ms: None,
        replied_at_ms: None,
        created_at_ms,
    }
}

#[test]
fn lists_only_unreplied_originals_to_existing_threads() {
    let (_dir, conn) = db();
    for row in [
        message("pm-old", "peer-a", None, 10),
        message("pm-new", "peer-b", None, 30),
        message("pm-replied", "peer-a", None, 20),
        message("pm-answer", "peer-a", Some("pm-x"), 40),
        message("pm-gone", "ghost", None, 50),
    ] {
        peer_message::insert(&conn, &row).expect("insert");
    }
    assert!(peer_message::mark_replied(&conn, "pm-replied", 25).expect("mark"));
    conn.execute(
        "UPDATE peer_message SET status = ?2 WHERE id = ?1",
        params!["pm-new", STATUS_DELIVERED],
    )
    .expect("deliver");
    let pending = status_extras(&conn, THREAD).expect("extras").peer_replies;
    let ids: Vec<&str> = pending
        .iter()
        .map(|item| item.message_id.as_str())
        .collect();
    assert_eq!(ids, vec!["pm-new", "pm-old"]);
    assert!(pending[0].delivered);
    assert!(!pending[1].delivered);
    assert_eq!(pending[0].to_title, "peer-b");
    assert_eq!(pending[0].sent_at_ms, 30);
}

#[test]
fn peer_replies_are_capped() {
    let (_dir, conn) = db();
    let cap = usize::try_from(PEER_REPLIES_MAX).expect("cap");
    for n in 0..=cap {
        let created = i64::try_from(n).expect("n");
        let row = message(&format!("pm-{n}"), "peer-a", None, created);
        peer_message::insert(&conn, &row).expect("insert");
    }
    let pending = status_extras(&conn, THREAD).expect("extras").peer_replies;
    assert_eq!(pending.len(), cap);
    assert_eq!(pending[0].message_id, format!("pm-{cap}"));
}
