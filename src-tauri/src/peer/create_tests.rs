use rusqlite::Connection;
use tempfile::{tempdir, TempDir};

use super::{create as create_with, CreateRequest, Created, THREAD_ID_PREFIX};
use crate::peer::service::{self, PeerError};
use crate::peer::types::{codes, BODY_MAX_CHARS, TITLE_MAX_CHARS};
use crate::storage::db::{open_user_db, peer_message};

const NOW: i64 = 1_000_000;

/// 项目 ws-1（发起对话 a 所在）、ws-2「报表」、ws-3 / ws-4 同名；对话 a（ws-1）、b（全局）、hidden。
pub(super) fn setup() -> (TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    for (uuid, name) in [
        ("ws-1", "ws-1"),
        ("ws-2", "报表"),
        ("ws-3", "同名"),
        ("ws-4", "同名"),
    ] {
        conn.execute(
            "INSERT INTO workspace (uuid, path, name, created_at, last_opened_at) \
             VALUES (?1, 'D:/' || ?1, ?2, '1', '1')",
            rusqlite::params![uuid, name],
        )
        .unwrap();
    }
    for (id, title, hidden, ws) in [
        ("a", "对话 A", 0, Some("ws-1")),
        ("b", "全局对话", 0, None),
        ("hidden", "子代理", 1, None),
    ] {
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at, is_hidden, workspace_uuid) \
             VALUES (?1, ?2, '{}', 0, ?3, ?4)",
            rusqlite::params![id, title, hidden, ws],
        )
        .unwrap();
    }
    (dir, conn)
}

/// 不指定目标项目的新建（既有行为）。
fn create(
    conn: &Connection,
    from: &str,
    title: &str,
    body: &str,
    now: i64,
) -> Result<Created, PeerError> {
    let request = CreateRequest {
        from_thread_id: from,
        title,
        body,
        workspace: None,
        model_key: None,
        reasoning_effort: None,
    };
    create_with(conn, &request, now)
}

pub(super) fn code(result: Result<Created, PeerError>) -> &'static str {
    result.unwrap_err().code
}

pub(super) fn thread_row(
    conn: &Connection,
    id: &str,
) -> (String, i64, Option<String>, Option<String>) {
    conn.query_row(
        "SELECT title, is_hidden, workspace_uuid, mode_signature FROM thread WHERE id = ?1",
        [id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    )
    .unwrap()
}

#[test]
fn create_makes_a_visible_conversation_in_the_same_project() {
    let (_dir, conn) = setup();
    let created = create(
        &conn,
        "a",
        "  整理需求  ",
        "把今天的会议纪要整理成待办",
        NOW,
    )
    .unwrap();

    assert!(created.thread_id.starts_with(THREAD_ID_PREFIX));
    assert_eq!(created.sent.to_thread_id, created.thread_id);
    assert_eq!(created.sent.hop, 0, "first message opens a new chain");

    let (title, hidden, workspace, mode_signature) = thread_row(&conn, &created.thread_id);
    assert_eq!(title, "整理需求", "title is trimmed");
    assert_eq!(
        hidden, 0,
        "the new conversation must be visible in the sidebar"
    );
    assert_eq!(
        workspace.as_deref(),
        Some("ws-1"),
        "joins the sender's project"
    );
    assert!(!created.target.cross_project);
    assert_eq!(
        mode_signature.as_deref(),
        Some("agent:lite"),
        "starts in Agent Lite, and the mode survives a restart through this signature"
    );

    let row = peer_message::get(&conn, &created.sent.message_id)
        .unwrap()
        .unwrap();
    assert_eq!(row.body, "把今天的会议纪要整理成待办");
    assert_eq!(row.from_thread_id, "a");
    assert_eq!(row.from_title, "对话 A");
    assert_eq!(row.to_thread_id, created.thread_id);
}

#[test]
fn global_sender_creates_a_global_conversation() {
    let (_dir, conn) = setup();
    let created = create(&conn, "b", "任务", "做事", NOW).unwrap();
    let (_, _, workspace, _) = thread_row(&conn, &created.thread_id);
    assert_eq!(workspace, None);
}

#[test]
fn the_new_conversation_can_be_addressed_and_replied_to() {
    let (_dir, conn) = setup();
    let created = create(&conn, "a", "任务", "做事", NOW).unwrap();
    // 新对话本身是可见对话：能收后续消息，也能把首信回给发起方。
    service::send(&conn, "b", &created.thread_id, "补充一句", NOW).unwrap();
    let replied = service::reply(
        &conn,
        &created.thread_id,
        &created.sent.message_id,
        "收到",
        NOW,
    )
    .unwrap();
    assert_eq!(replied.to_thread_id, "a");
    assert_eq!(replied.hop, 1);
}

#[test]
fn rejects_bad_titles_bodies_and_senders() {
    let (_dir, conn) = setup();
    assert_eq!(
        code(create(&conn, "a", "  ", "做事", NOW)),
        codes::TITLE_INVALID
    );
    assert_eq!(
        code(create(&conn, "a", "任务", "  ", NOW)),
        codes::BODY_INVALID
    );
    let long_title = "题".repeat(TITLE_MAX_CHARS + 1);
    assert_eq!(
        code(create(&conn, "a", &long_title, "做事", NOW)),
        codes::TITLE_INVALID
    );
    let long_body = "字".repeat(BODY_MAX_CHARS + 1);
    assert_eq!(
        code(create(&conn, "a", "任务", &long_body, NOW)),
        codes::BODY_INVALID
    );
    assert_eq!(
        code(create(&conn, "missing", "任务", "做事", NOW)),
        codes::THREAD_NOT_FOUND
    );
    assert_eq!(
        code(create(&conn, "hidden", "任务", "做事", NOW)),
        codes::THREAD_NOT_FOUND,
        "subagent / task threads cannot spawn a conversation"
    );
}

#[test]
fn a_rejected_create_leaves_no_orphan_conversation() {
    let (_dir, conn) = setup();
    // 正文超限在建对话之前就被拒：库里不应多出任何 thread 行。
    let long_body = "字".repeat(BODY_MAX_CHARS + 1);
    assert_eq!(
        code(create(&conn, "a", "任务", &long_body, NOW)),
        codes::BODY_INVALID
    );
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM thread", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 3);
}

#[test]
fn a_failed_first_message_discards_the_new_conversation() {
    let (_dir, conn) = setup();
    // 首信落库失败（这里用删表模拟宿主存储故障）：刚建的对话与项目绑定都要撤掉。
    conn.execute_batch("DROP TABLE peer_message").unwrap();
    assert_eq!(
        code(create(&conn, "a", "任务", "做点事", NOW)),
        codes::STORE_FAILED
    );
    let threads: i64 = conn
        .query_row("SELECT COUNT(*) FROM thread", [], |row| row.get(0))
        .unwrap();
    assert_eq!(threads, 3);
    let bound: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM workspace_thread WHERE thread_id LIKE 'thread-%'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(bound, 0);
}
