use serde_json::json;

use super::*;
use crate::tui_bridge::secret_card_kind::markers;

fn card() -> Value {
    json!({
        "type": QUESTION_FRAME,
        "question_id": "Q1",
        "questions": [{ "id": "a", "input_kind": "secret_env_delete", "names": ["DEMO_KEY"] }],
    })
}

#[test]
fn need_id_matches_the_phone_lock() {
    assert_eq!(need_id("Q1"), "q:Q1");
}

#[test]
fn sidecar_reply_without_success_counts_as_accepted() {
    assert!(accepted(&json!({})));
    assert!(accepted(&json!({ "success": true })));
    assert!(!accepted(&json!({ "success": false })));
}

#[tokio::test]
async fn old_clients_never_register_cards() {
    let (conn, _rx) = Connection::detached();
    // 没 `hello`（按最旧算）：直接返回，不碰宿主状态。
    observe(&conn, "s1", "t1", &card());
    assert!(conn.account.secrets().entry("Q1", "a").is_none());
}

#[tokio::test]
async fn non_question_frames_are_ignored() {
    let (conn, _rx) = Connection::detached();
    observe(
        &conn,
        "s1",
        "t1",
        &json!({ "type": "text", "question_id": "Q1" }),
    );
    assert!(conn.account.secrets().entry("Q1", "a").is_none());
}

#[tokio::test]
async fn unregistered_cards_pass_through_untouched() {
    let (conn, _rx) = Connection::detached();
    let answers = json!([{ "question_id": "x", "selected": ["ok"], "free_text": "note" }]);
    assert_eq!(merge(&conn, "Q9", answers.clone()).unwrap(), answers);
}

#[tokio::test]
async fn registered_cards_reject_success_markers_from_turn_answer() {
    let (conn, _rx) = Connection::detached();
    conn.account.secrets().register("s1", "t1", &card(), None);
    let saved = json!([{ "question_id": "a", "selected": [markers::SECRET_ENV_DELETED] }]);
    let error = merge(&conn, "Q1", saved).unwrap_err();
    assert_eq!(error.code, codes::SECRET_ANSWER_REJECTED);
    let declined = json!([{ "question_id": "a", "selected": [markers::SECRET_ENV_DECLINED] }]);
    let merged = merge(&conn, "Q1", declined).unwrap();
    assert_eq!(merged[0]["selected"], json!([markers::SECRET_ENV_DECLINED]));
}

#[tokio::test]
async fn turn_end_and_answers_drop_the_registration() {
    let (conn, _rx) = Connection::detached();
    conn.account.secrets().register("s1", "t1", &card(), None);
    release(&conn, Some("other-stream"));
    assert!(conn.account.secrets().entry("Q1", "a").is_some());
    release(&conn, Some("s1"));
    assert!(conn.account.secrets().entry("Q1", "a").is_none());
    conn.account.secrets().register("s1", "t1", &card(), None);
    answered(&conn, "Q1", true);
    assert!(conn.account.secrets().entry("Q1", "a").is_none());
}
