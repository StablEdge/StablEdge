//! `create` 指定模型：记进新对话自己的 `thread.meta.model_key`，任何窗口认领时都能读到。

use rusqlite::Connection;

use super::tests::{code, setup};
use super::{create as create_with, CreateRequest, Created};
use crate::commands::storage::{set_thread_model_key, thread_model_key, thread_reasoning_effort};
use crate::peer::inbox;
use crate::peer::service::PeerError;
use crate::peer::types::{codes, MODEL_KEY_MAX_CHARS, REASONING_EFFORT_MAX_CHARS};

const NOW: i64 = 1_000_000;

fn create_with_model(
    conn: &Connection,
    workspace: Option<&str>,
    model_key: Option<&str>,
) -> Result<Created, PeerError> {
    create_with_effort(conn, workspace, model_key, None)
}

fn create_with_effort(
    conn: &Connection,
    workspace: Option<&str>,
    model_key: Option<&str>,
    reasoning_effort: Option<&str>,
) -> Result<Created, PeerError> {
    let request = CreateRequest {
        from_thread_id: "a",
        title: "任务",
        body: "做事",
        workspace,
        model_key,
        reasoning_effort,
    };
    create_with(conn, &request, NOW)
}

#[test]
fn chosen_effort_is_remembered_and_carried_by_any_claim() {
    let (_dir, conn) = setup();
    let created =
        create_with_effort(&conn, Some("报表"), Some("openai/gpt"), Some(" high ")).unwrap();
    assert_eq!(created.reasoning_effort.as_deref(), Some("high"));
    assert_eq!(
        thread_reasoning_effort(&conn, &created.thread_id)
            .unwrap()
            .as_deref(),
        Some("high")
    );
    let claim = inbox::claim(&conn, &created.thread_id, NOW)
        .unwrap()
        .unwrap();
    assert_eq!(claim.thread_model_key.as_deref(), Some("openai/gpt"));
    assert_eq!(claim.thread_reasoning_effort.as_deref(), Some("high"));
}

#[test]
fn without_an_effort_the_claim_carries_none() {
    let (_dir, conn) = setup();
    let created = create_with_effort(&conn, None, Some("openai/gpt"), Some("  ")).unwrap();
    assert_eq!(created.reasoning_effort, None);
    let claim = inbox::claim(&conn, &created.thread_id, NOW)
        .unwrap()
        .unwrap();
    assert_eq!(claim.thread_reasoning_effort, None);
}

#[test]
fn an_overlong_effort_is_rejected_before_creating() {
    let (_dir, conn) = setup();
    let long = "e".repeat(REASONING_EFFORT_MAX_CHARS + 1);
    let rejected = create_with_effort(&conn, None, Some("openai/gpt"), Some(&long));
    assert_eq!(code(rejected), codes::EFFORT_INVALID);
    let threads: i64 = conn
        .query_row("SELECT COUNT(*) FROM thread", [], |row| row.get(0))
        .unwrap();
    assert_eq!(threads, 3, "no orphan conversation");
}

#[test]
fn chosen_model_is_remembered_by_the_new_conversation() {
    let (_dir, conn) = setup();
    let created = create_with_model(&conn, None, Some(" openai/gpt ")).unwrap();
    assert_eq!(created.model_key.as_deref(), Some("openai/gpt"));
    assert_eq!(
        thread_model_key(&conn, &created.thread_id)
            .unwrap()
            .as_deref(),
        Some("openai/gpt")
    );
}

#[test]
fn any_claim_carries_the_remembered_model_even_across_projects() {
    let (_dir, conn) = setup();
    // 跨项目新建：认领的是目标项目的窗口（或任意窗口），不是发起方；模型从对话自己身上读。
    let created = create_with_model(&conn, Some("报表"), Some("openai/gpt")).unwrap();
    assert!(created.target.cross_project);
    let claim = inbox::claim(&conn, &created.thread_id, NOW)
        .unwrap()
        .unwrap();
    assert_eq!(claim.thread_model_key.as_deref(), Some("openai/gpt"));
}

#[test]
fn without_a_model_nothing_is_remembered() {
    let (_dir, conn) = setup();
    for blank in [None, Some("   ")] {
        let created = create_with_model(&conn, None, blank).unwrap();
        assert_eq!(created.model_key, None);
        let claim = inbox::claim(&conn, &created.thread_id, NOW)
            .unwrap()
            .unwrap();
        assert_eq!(
            claim.thread_model_key, None,
            "claim falls back to the window's choice"
        );
    }
}

#[test]
fn an_overlong_model_key_is_rejected_before_creating() {
    let (_dir, conn) = setup();
    let long = "m".repeat(MODEL_KEY_MAX_CHARS + 1);
    assert_eq!(
        code(create_with_model(&conn, None, Some(&long))),
        codes::MODEL_KEY_INVALID
    );
    let threads: i64 = conn
        .query_row("SELECT COUNT(*) FROM thread", [], |row| row.get(0))
        .unwrap();
    assert_eq!(threads, 3, "no orphan conversation");
}

#[test]
fn shares_the_channel_model_slot_and_keeps_other_meta() {
    let (_dir, conn) = setup();
    conn.execute(
        "UPDATE thread SET meta_json = '{\"plugins\":[\"p\"],\"model_key\":\"old\"}' WHERE id = 'a'",
        [],
    )
    .unwrap();
    assert_eq!(
        thread_model_key(&conn, "a").unwrap().as_deref(),
        Some("old")
    );
    set_thread_model_key(&conn, "a", "new").unwrap();
    let meta: String = conn
        .query_row("SELECT meta_json FROM thread WHERE id = 'a'", [], |row| {
            row.get(0)
        })
        .unwrap();
    let meta: serde_json::Value = serde_json::from_str(&meta).unwrap();
    assert_eq!(meta["model_key"], "new");
    assert_eq!(meta["plugins"][0], "p", "other channel prefs survive");
}
