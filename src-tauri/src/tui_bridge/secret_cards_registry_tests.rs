use serde_json::json;

use super::*;
use crate::tui_bridge::secret_card_kind::markers;

fn frame(question_id: &str, questions: Value) -> Value {
    json!({ "type": "ask_user_question", "question_id": question_id, "questions": questions })
}

fn env_card() -> Value {
    frame(
        "Q1",
        json!([
            { "id": "a", "input_kind": "secret_env", "names": ["DEMO_KEY"], "group": "demo" },
            { "id": "b", "input_kind": "credential", "domain": "example.test" },
        ]),
    )
}

fn mixed_card() -> Value {
    frame(
        "Q2",
        json!([
            { "id": "plain", "input_kind": "text" },
            { "id": "s", "input_kind": "secret_env_token_grant", "thread_id": "t-spec" },
        ]),
    )
}

#[test]
fn only_secret_kinds_are_registered_once_and_without_values() {
    let mut registry = Registry::default();
    assert_eq!(registry.register("s1", "t1", &env_card(), None), 2);
    assert_eq!(registry.register("s1", "t1", &env_card(), None), 0);
    let entry = registry.entry("Q1", "a").unwrap();
    assert_eq!(entry.kind, Kind::SecretEnv);
    assert_eq!(entry.names, ["DEMO_KEY"]);
    assert_eq!(entry.group.as_deref(), Some("demo"));
    assert_eq!(entry.thread_id, "t1");
    assert_eq!(entry.state, EntryState::Open);
    let text_only = frame("Q3", json!([{ "id": "x", "input_kind": "text" }]));
    assert_eq!(registry.register("s1", "t1", &text_only, None), 0);
    assert!(registry.entry("Q3", "x").is_none());
}

#[test]
fn spec_thread_wins_over_the_turn_thread() {
    let mut registry = Registry::default();
    registry.register("s1", "t1", &mixed_card(), None);
    assert_eq!(registry.entry("Q2", "s").unwrap().thread_id, "t-spec");
}

#[test]
fn registry_is_capped() {
    let mut registry = Registry::default();
    for index in 0..MAX_ENTRIES {
        let card = frame(
            &format!("Q{index}"),
            json!([{ "id": "a", "input_kind": "secret_env_delete", "names": ["N"] }]),
        );
        assert_eq!(registry.register("s1", "t1", &card, None), 1);
    }
    assert_eq!(registry.register("s1", "t1", &env_card(), None), 0);
}

#[test]
fn state_moves_open_in_flight_resolved_and_back() {
    let mut registry = Registry::default();
    registry.register("s1", "t1", &env_card(), None);
    assert!(registry.begin("Q1", "a"));
    assert!(!registry.begin("Q1", "a"));
    registry.reopen("Q1", "a");
    assert!(registry.begin("Q1", "a"));
    registry.resolve("Q1", "a", markers::SECRET_ENV_SAVED, String::new());
    assert!(!registry.begin("Q1", "a"));
    assert!(!registry.begin("Q1", "missing"));
}

#[test]
fn answers_are_ready_only_when_every_question_is_resolved() {
    let mut registry = Registry::default();
    registry.register("s1", "t1", &env_card(), None);
    registry.resolve("Q1", "a", markers::SECRET_ENV_SAVED, String::new());
    assert!(registry.ready_answers("Q1").is_none());
    registry.resolve("Q1", "b", markers::CREDENTIAL_SAVED, "someone".into());
    let answers = registry.ready_answers("Q1").unwrap();
    assert_eq!(answers[0]["selected"], json!([markers::SECRET_ENV_SAVED]));
    assert_eq!(answers[1]["free_text"], "someone");
    // 混合卡里有普通题：宿主不替整张卡作答。
    registry.register("s1", "t1", &mixed_card(), None);
    registry.resolve("Q2", "s", markers::SECRET_ENV_GRANTED, String::new());
    assert!(registry.ready_answers("Q2").is_none());
}

#[test]
fn drain_returns_only_claimed_cards_of_that_turn() {
    let mut registry = Registry::default();
    registry.register("s1", "t1", &env_card(), None);
    registry.register("s2", "t1", &mixed_card(), None);
    registry.mark_claimed("Q1");
    assert!(registry.drain(Some("s2")).is_empty());
    assert!(registry.entry("Q2", "s").is_none());
    assert_eq!(registry.drain(None), ["Q1".to_owned()]);
    assert!(registry.entry("Q1", "a").is_none());
    assert_eq!(registry.remove("Q1"), None);
}

#[test]
fn merge_replaces_secret_answers_and_keeps_plain_ones() {
    let mut registry = Registry::default();
    registry.register("s1", "t1", &mixed_card(), None);
    registry.resolve("Q2", "s", markers::SECRET_ENV_GRANTED, String::new());
    let answers = [
        json!({ "question_id": "plain", "selected": ["是"], "free_text": "备注" }),
        json!({ "question_id": "s", "selected": [markers::SECRET_ENV_DECLINED], "free_text": "" }),
    ];
    let merged = registry.merge("Q2", &answers).unwrap().unwrap();
    assert_eq!(merged[0], answers[0]);
    assert_eq!(merged[1]["selected"], json!([markers::SECRET_ENV_GRANTED]));
}

#[test]
fn merge_fills_in_missing_secret_answers_as_declined() {
    let mut registry = Registry::default();
    registry.register("s1", "t1", &mixed_card(), None);
    let answers = [json!({ "question_id": "plain", "selected": ["是"], "free_text": "" })];
    let merged = registry.merge("Q2", &answers).unwrap().unwrap();
    assert_eq!(merged.len(), 2);
    assert_eq!(merged[1]["question_id"], "s");
    assert_eq!(merged[1]["selected"], json!([markers::SECRET_ENV_DECLINED]));
}

#[test]
fn merge_keeps_the_unsupported_marker_for_open_questions() {
    let mut registry = Registry::default();
    registry.register("s1", "t1", &mixed_card(), None);
    let answers = [json!({ "question_id": "s", "selected": [UNSUPPORTED_MARKER] })];
    let merged = registry.merge("Q2", &answers).unwrap().unwrap();
    let secret = merged.iter().find(|a| a["question_id"] == "s").unwrap();
    assert_eq!(secret["selected"], json!([UNSUPPORTED_MARKER]));
    assert_eq!(secret["free_text"], "");
}

#[test]
fn merge_rejects_success_markers_and_free_text_from_the_client() {
    let mut registry = Registry::default();
    registry.register("s1", "t1", &mixed_card(), None);
    let saved = [json!({ "question_id": "s", "selected": [markers::SECRET_ENV_GRANTED] })];
    assert!(registry.merge("Q2", &saved).is_err());
    let with_text = [json!({
        "question_id": "s",
        "selected": [markers::SECRET_ENV_DECLINED],
        "free_text": "value-like text",
    })];
    assert!(registry.merge("Q2", &with_text).is_err());
    assert_eq!(registry.merge("unknown", &saved), Ok(None));
}
