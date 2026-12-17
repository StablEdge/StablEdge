use serde_json::json;

use super::group::members_after_join;
use super::*;
use crate::tui_bridge::secret_cards_registry::EntryState;

/// 测试值：明显不是真密钥。
const DEMO_VALUE: &str = "demo-value-not-a-secret";

fn entry(kind: Kind, names: &[&str]) -> Entry {
    Entry {
        kind,
        names: names.iter().map(|n| (*n).to_owned()).collect(),
        domain: "example.test".into(),
        description: String::new(),
        group: Some("agent-group".into()),
        profile_id: String::new(),
        plugin_id: String::new(),
        thread_id: "t1".into(),
        scope: None,
        state: EntryState::Open,
    }
}

fn field_of(error: &BridgeError) -> &str {
    error.detail.extra["field"].as_str().unwrap_or_default()
}

#[test]
fn decline_is_always_allowed_and_carries_no_values() {
    for kind in [
        Kind::Credential,
        Kind::SecretEnv,
        Kind::TokenGrant,
        Kind::PluginActivation,
    ] {
        let input = read_input(&entry(kind, &[]), actions::DECLINE, &json!({})).unwrap();
        assert!(matches!(input, Input::None));
    }
}

#[test]
fn action_must_match_the_card_kind() {
    let error = read_input(
        &entry(Kind::SecretEnvDelete, &["A"]),
        actions::SAVE,
        &json!({}),
    )
    .err()
    .unwrap();
    assert_eq!(error.code, codes::SECRET_FIELDS_INVALID);
    assert_eq!(field_of(&error), "action");
    assert!(read_input(
        &entry(Kind::SecretEnvDelete, &["A"]),
        actions::DELETE,
        &json!({})
    )
    .is_ok());
    assert!(read_input(
        &entry(Kind::PluginActivation, &[]),
        actions::ALLOW,
        &json!({})
    )
    .is_ok());
}

#[test]
fn credential_needs_username_and_password() {
    let card = entry(Kind::Credential, &[]);
    let error = read_input(&card, actions::SAVE, &json!({ "password": DEMO_VALUE }))
        .err()
        .unwrap();
    assert_eq!(field_of(&error), "username");
    let error = read_input(&card, actions::SAVE, &json!({ "username": "someone" }))
        .err()
        .unwrap();
    assert_eq!(field_of(&error), "password");
    let ok = read_input(
        &card,
        actions::SAVE,
        &json!({ "username": " someone ", "password": DEMO_VALUE }),
    )
    .unwrap();
    match ok {
        Input::Credential { username, password } => {
            assert_eq!(username, "someone");
            assert_eq!(password.as_str(), DEMO_VALUE);
        }
        _ => panic!("credential input expected"),
    }
}

#[test]
fn secret_env_names_must_match_exactly() {
    let card = entry(Kind::SecretEnv, &["A", "B"]);
    let extra = json!({ "values": { "A": DEMO_VALUE, "B": DEMO_VALUE, "C": DEMO_VALUE } });
    let error = read_input(&card, actions::SAVE, &extra).err().unwrap();
    assert_eq!(field_of(&error), "C");
    let missing = json!({ "values": { "A": DEMO_VALUE } });
    assert_eq!(
        field_of(&read_input(&card, actions::SAVE, &missing).err().unwrap()),
        "B"
    );
    let empty = json!({ "values": { "A": DEMO_VALUE, "B": "" } });
    assert_eq!(
        field_of(&read_input(&card, actions::SAVE, &empty).err().unwrap()),
        "B"
    );
    let long = "x".repeat(MAX_VALUE_BYTES + 1);
    let too_long = json!({ "values": { "A": DEMO_VALUE, "B": long } });
    assert_eq!(
        field_of(&read_input(&card, actions::SAVE, &too_long).err().unwrap()),
        "B"
    );
}

#[test]
fn errors_name_the_field_but_never_echo_values() {
    let card = entry(Kind::SecretEnv, &["A"]);
    let empty = json!({ "values": { "A": "" } });
    let error = read_input(&card, actions::SAVE, &empty).err().unwrap();
    assert!(!error.message.contains(DEMO_VALUE));
    let ok = json!({ "values": { "A": DEMO_VALUE } });
    assert!(read_input(&card, actions::SAVE, &ok).is_ok());
}

#[test]
fn group_from_request_overrides_the_agent_suggestion() {
    let card = entry(Kind::SecretEnv, &["A"]);
    let keep = read_input(
        &card,
        actions::SAVE,
        &json!({ "values": { "A": DEMO_VALUE } }),
    )
    .unwrap();
    assert!(matches!(keep, Input::SecretEnv { group: Some(ref g), .. } if g == "agent-group"));
    let cleared = json!({ "values": { "A": DEMO_VALUE }, "group": "  " });
    let none = read_input(&card, actions::SAVE, &cleared).unwrap();
    assert!(matches!(none, Input::SecretEnv { group: None, .. }));
}

#[test]
fn members_after_join_counts_existing_members_once() {
    let existing = vec![
        ("A".to_owned(), Some("Demo".to_owned())),
        ("B".to_owned(), Some("demo".to_owned())),
        ("C".to_owned(), Some("other".to_owned())),
        ("D".to_owned(), None),
    ];
    let names = vec!["B".to_owned(), "E".to_owned()];
    assert_eq!(members_after_join(&existing, "demo", &names), 3);
    assert_eq!(members_after_join(&existing, "", &names), 0);
}

#[test]
fn scope_errors_become_scope_changed_and_others_keep_their_code() {
    let stale = SerializableError::new(SCOPE_STALE, "downstream text");
    assert_eq!(store_failed(&stale).code, codes::SECRET_SCOPE_CHANGED);
    let full = SerializableError::new("SECRET_ENV_GROUP_FULL", "downstream text");
    let error = store_failed(&full);
    assert_eq!(error.code, "SECRET_ENV_GROUP_FULL");
    assert!(!error.message.contains("downstream text"));
    assert_eq!(
        error.detail.message_key.as_deref(),
        Some(keys::SECRET_STORE_FAILED)
    );
}

#[tokio::test]
async fn submit_for_an_unknown_card_is_not_found() {
    let (conn, _rx) = Connection::detached();
    let params = json!({ "question_id": "Q1", "sub_id": "a", "action": "decline" });
    let error = submit(&conn, &params).await.unwrap_err();
    assert_eq!(error.code, codes::SECRET_QUESTION_NOT_FOUND);
}
