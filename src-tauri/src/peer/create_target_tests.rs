//! `create` 指定目标项目 / 全局 / 找不到 / 重名 / 跨账号。基础夹具与 `create_tests` 共用。

use rusqlite::Connection;

use super::tests::{code, setup, thread_row};
use super::{create as create_with, CreateRequest, Created};
use crate::peer::service::PeerError;
use crate::peer::target::GLOBAL_WORKSPACE;
use crate::peer::types::codes;

const NOW: i64 = 1_000_000;

fn create_in(conn: &Connection, from: &str, workspace: &str) -> Result<Created, PeerError> {
    let request = CreateRequest {
        from_thread_id: from,
        title: "任务",
        body: "做事",
        workspace: Some(workspace),
        model_key: None,
        reasoning_effort: None,
    };
    create_with(conn, &request, NOW)
}

fn thread_count(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM thread", [], |row| row.get(0))
        .unwrap()
}

fn bound_workspace(conn: &Connection, thread_id: &str) -> Option<String> {
    conn.query_row(
        "SELECT workspace_uuid FROM workspace_thread WHERE thread_id = ?1",
        [thread_id],
        |row| row.get(0),
    )
    .ok()
}

#[test]
fn creates_in_a_named_project_other_than_the_senders() {
    let (_dir, conn) = setup();
    let created = create_in(&conn, "a", "报表").unwrap();
    let (_, _, workspace, _) = thread_row(&conn, &created.thread_id);
    assert_eq!(workspace.as_deref(), Some("ws-2"));
    assert_eq!(
        bound_workspace(&conn, &created.thread_id).as_deref(),
        Some("ws-2"),
        "workspace_thread is written for the target project, not the sender's"
    );
    assert!(created.target.cross_project);
    assert_eq!(created.target.source.as_ref().unwrap().uuid, "ws-1");
    // 按 uuid 指定同样可以；指定成发起方自己的项目不算跨项目。
    let same = create_in(&conn, "a", "ws-1").unwrap();
    assert!(!same.target.cross_project);
}

#[test]
fn creates_a_global_conversation_from_a_project() {
    let (_dir, conn) = setup();
    let created = create_in(&conn, "a", GLOBAL_WORKSPACE).unwrap();
    let (_, _, workspace, _) = thread_row(&conn, &created.thread_id);
    assert_eq!(workspace, None);
    assert_eq!(bound_workspace(&conn, &created.thread_id), None);
    assert!(created.target.cross_project);
    assert!(created.target.workspace.is_none());
}

#[test]
fn a_global_sender_can_target_a_project() {
    let (_dir, conn) = setup();
    let created = create_in(&conn, "b", "ws-2").unwrap();
    let (_, _, workspace, _) = thread_row(&conn, &created.thread_id);
    assert_eq!(workspace.as_deref(), Some("ws-2"));
    assert!(created.target.cross_project);
}

#[test]
fn unknown_and_ambiguous_projects_are_rejected_before_creating() {
    let (_dir, conn) = setup();
    let missing = create_in(&conn, "a", "不存在").unwrap_err();
    assert_eq!(missing.code, codes::WORKSPACE_NOT_FOUND);
    assert_eq!(missing.candidates.len(), 4, "lists the registered projects");
    let ambiguous = create_in(&conn, "a", "同名").unwrap_err();
    assert_eq!(ambiguous.code, codes::WORKSPACE_AMBIGUOUS);
    let mut uuids: Vec<&str> = ambiguous
        .candidates
        .iter()
        .map(|item| item.uuid.as_str())
        .collect();
    uuids.sort_unstable();
    assert_eq!(uuids, ["ws-3", "ws-4"]);
    assert_eq!(
        thread_count(&conn),
        3,
        "no conversation is created on rejection"
    );
}

#[test]
fn a_project_of_another_account_is_not_reachable() {
    // 每个账号一份 user.db：另一个账号登记的项目在这个库里根本不存在。
    let (_other_dir, other) = setup();
    other
        .execute(
            "INSERT INTO workspace (uuid, path, name, created_at, last_opened_at) \
             VALUES ('ws-other-account', 'D:/other', '别人的项目', '1', '1')",
            [],
        )
        .unwrap();
    let (_dir, conn) = setup();
    for requested in ["ws-other-account", "别人的项目"] {
        assert_eq!(
            code(create_in(&conn, "a", requested)),
            codes::WORKSPACE_NOT_FOUND
        );
    }
    assert_eq!(thread_count(&conn), 3);
}
