//! 任务新开对话：项目必须是登记过的、对话确实归到该项目；选的模型记在对话自己身上。

use rusqlite::Connection;
use tempfile::{tempdir, TempDir};

use super::{
    create_in, ensure_model_for_new_thread, new_thread, opens_thread, MODEL_KEY_MAX_CHARS,
};
#[cfg(feature = "gui")]
use crate::commands::issue_delivery::with_thread_model;
use crate::commands::storage::thread_model_key;
use crate::issues::codes::{IssueError, ISSUE_INVALID_INPUT};
#[cfg(feature = "gui")]
use crate::issues::model::IssueDeliveryClaim;
use crate::storage::db::open_user_db;

const WORKSPACE: &str = "ws-issue";

fn setup() -> (TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute(
        "INSERT INTO workspace (uuid, path, name, created_at, last_opened_at) \
         VALUES (?1, 'D:/issue', '任务项目', '1', '1')",
        [WORKSPACE],
    )
    .unwrap();
    (dir, conn)
}

fn thread_count(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM thread", [], |row| row.get(0))
        .unwrap()
}

/// 对话行上的项目与项目绑定表里的项目（侧栏按后者列对话）。
fn placement(conn: &Connection, id: &str) -> (Option<String>, Vec<String>) {
    let column = conn
        .query_row(
            "SELECT workspace_uuid FROM thread WHERE id = ?1",
            [id],
            |row| row.get(0),
        )
        .unwrap();
    let mut stmt = conn
        .prepare("SELECT workspace_uuid FROM workspace_thread WHERE thread_id = ?1")
        .unwrap();
    let bound = stmt
        .query_map([id], |row| row.get(0))
        .unwrap()
        .collect::<Result<Vec<String>, _>>()
        .unwrap();
    (column, bound)
}

fn code(result: Result<String, IssueError>) -> &'static str {
    result.expect_err("should be rejected").code
}

#[test]
fn chosen_workspace_and_model_land_on_the_new_thread() {
    let (_dir, conn) = setup();
    let id = create_in(&conn, "修登录", Some(WORKSPACE), Some(" openai/gpt ")).unwrap();
    assert_eq!(
        placement(&conn, &id),
        (Some(WORKSPACE.to_owned()), vec![WORKSPACE.to_owned()])
    );
    assert_eq!(
        thread_model_key(&conn, &id).unwrap().as_deref(),
        Some("openai/gpt")
    );
}

#[cfg(feature = "gui")]
#[test]
fn a_claimed_delivery_carries_the_remembered_model() {
    let (dir, conn) = setup();
    let id = create_in(&conn, "修登录", Some(WORKSPACE), Some("openai/gpt")).unwrap();
    let claimed = IssueDeliveryClaim {
        claim_id: Some("claim-1".into()),
        ..IssueDeliveryClaim::default()
    };
    let carried = with_thread_model(claimed, dir.path(), &id);
    assert_eq!(carried.thread_model_key.as_deref(), Some("openai/gpt"));
    // 没认领到投递时不带；没记模型的对话也不带。
    let empty = with_thread_model(IssueDeliveryClaim::default(), dir.path(), &id);
    assert_eq!(empty.thread_model_key, None);
    let plain = create_in(&conn, "修登录", None, None).unwrap();
    let claimed = IssueDeliveryClaim {
        claim_id: Some("claim-2".into()),
        ..IssueDeliveryClaim::default()
    };
    assert_eq!(
        with_thread_model(claimed, dir.path(), &plain).thread_model_key,
        None
    );
}

#[test]
fn without_a_model_the_thread_keeps_the_window_default() {
    let (_dir, conn) = setup();
    let id = create_in(&conn, "修登录", Some(WORKSPACE), Some("   ")).unwrap();
    assert_eq!(thread_model_key(&conn, &id).unwrap(), None);
    let global = create_in(&conn, "全局任务", Some("  "), None).unwrap();
    assert_eq!(placement(&conn, &global), (None, Vec::new()));
}

#[test]
fn an_unregistered_workspace_is_rejected_before_creating() {
    let (_dir, conn) = setup();
    let rejected = create_in(&conn, "修登录", Some("ws-missing"), Some("openai/gpt"));
    assert_eq!(code(rejected), ISSUE_INVALID_INPUT);
    assert_eq!(thread_count(&conn), 0, "no orphan conversation");
}

#[test]
fn an_overlong_model_key_is_rejected_before_creating() {
    let (_dir, conn) = setup();
    let long = "m".repeat(MODEL_KEY_MAX_CHARS + 1);
    assert_eq!(
        code(create_in(&conn, "修登录", Some(WORKSPACE), Some(&long))),
        ISSUE_INVALID_INPUT
    );
    assert_eq!(thread_count(&conn), 0, "no orphan conversation");
}

#[test]
fn only_an_agent_without_a_chosen_thread_opens_one() {
    assert!(opens_thread(true, None));
    assert!(opens_thread(true, Some("  ")));
    assert!(!opens_thread(true, Some("thread-a")));
    assert!(!opens_thread(false, None));
}

#[test]
fn a_model_without_a_new_thread_is_rejected_not_ignored() {
    assert!(ensure_model_for_new_thread(Some("openai/gpt"), true).is_ok());
    assert!(ensure_model_for_new_thread(None, false).is_ok());
    assert!(ensure_model_for_new_thread(Some(" "), false).is_ok());
    let rejected = ensure_model_for_new_thread(Some("openai/gpt"), false);
    assert_eq!(rejected.expect_err("reject").code, ISSUE_INVALID_INPUT);
}

#[test]
fn the_command_entry_opens_the_user_db_under_the_root() {
    let (dir, conn) = setup();
    let id = new_thread(dir.path(), "接入", Some(WORKSPACE), None).unwrap();
    assert_eq!(
        placement(&conn, &id),
        (Some(WORKSPACE.to_owned()), vec![WORKSPACE.to_owned()])
    );
    assert_eq!(thread_model_key(&conn, &id).unwrap(), None);
    // 接入时来源对话的项目已被移除：同样先拒，不留半截对话。
    let gone = new_thread(dir.path(), "接入", Some("ws-gone"), None);
    assert_eq!(code(gone), ISSUE_INVALID_INPUT);
    assert_eq!(thread_count(&conn), 1);
}
