use super::*;
use crate::tui_bridge::protocol::account::CLIENT_PROTOCOL_SECRET_CARDS;
use crate::tui_bridge::version::parse;

#[test]
fn unknown_client_counts_as_the_oldest() {
    let account = ConnAccount::default();
    assert!(!account.client_at_least(CLIENT_PROTOCOL_SECRET_CARDS));
}

#[test]
fn client_version_is_compared_against_the_named_threshold() {
    let threshold = parse(CLIENT_PROTOCOL_SECRET_CARDS).unwrap();
    let at = ConnAccount::default();
    at.set_client(threshold.clone());
    assert!(at.client_at_least(CLIENT_PROTOCOL_SECRET_CARDS));

    let mut older = threshold.clone();
    older.minor = older.minor.saturating_sub(1);
    let old = ConnAccount::default();
    old.set_client(older);
    assert!(!old.client_at_least(CLIENT_PROTOCOL_SECRET_CARDS));

    let mut newer = threshold;
    newer.major += 1;
    let new = ConnAccount::default();
    new.set_client(newer);
    assert!(new.client_at_least(CLIENT_PROTOCOL_SECRET_CARDS));
}

#[test]
fn client_version_is_fixed_after_hello() {
    let account = ConnAccount::default();
    account.set_client(parse(CLIENT_PROTOCOL_SECRET_CARDS).unwrap());
    account.set_client(parse("0.1.0").unwrap());
    assert!(account.client_at_least(CLIENT_PROTOCOL_SECRET_CARDS));
}

#[test]
fn bad_threshold_never_passes() {
    let account = ConnAccount::default();
    account.set_client(parse(CLIENT_PROTOCOL_SECRET_CARDS).unwrap());
    assert!(!account.client_at_least("not-a-version"));
}

#[tokio::test]
async fn disconnect_clears_pending_state_and_cards() {
    let (conn, _rx) = super::super::connection::Connection::detached();
    let frame = serde_json::json!({
        "type": "ask_user_question",
        "question_id": "Q1",
        "questions": [{ "id": "a", "input_kind": "secret_env_token_grant" }],
    });
    conn.account.secrets().register("s1", "t1", &frame, None);
    on_disconnect(&conn).await;
    assert!(conn.account.secrets().entry("Q1", "a").is_none());
    assert!(conn.account.password_change.lock().await.is_none());
}
