use super::*;

fn meta(raw: Value) -> Map<String, Value> {
    raw.as_object().cloned().unwrap_or_default()
}

#[test]
fn need_ids_need_a_known_prefix_and_a_raw_id() {
    assert_eq!(parse_need_id("a:x1"), Some((Kind::Approval, "x1")));
    assert_eq!(parse_need_id("q:x2"), Some((Kind::Question, "x2")));
    assert_eq!(parse_need_id("d:x3"), Some((Kind::Decision, "x3")));
    assert_eq!(parse_need_id("q:"), None);
    assert_eq!(parse_need_id("z:x"), None);
}

#[test]
fn hidden_input_kinds_are_not_answerable_on_the_phone() {
    let plain = meta(json!({ "questions": [{ "id": "a", "question": "?" }] }));
    assert!(answerable(&plain));
    let secret = meta(json!({ "questions": [
        { "id": "a", "question": "?" }, { "id": "b", "inputKind": "secret_env" }
    ] }));
    assert!(!answerable(&secret));
}

#[test]
fn answers_split_options_from_free_text_and_need_every_question() {
    let questions = meta(json!({ "questions": [
        { "id": "a", "options": [{ "label": "Yes" }, { "label": "No" }] },
        { "options": [] },
    ] }));
    let got = answer_payload(
        &questions,
        Some(&json!({ "a": ["Yes", "maybe"], "q2": "later" })),
    );
    assert_eq!(
        got,
        Some(json!([
            { "question_id": "a", "selected": ["Yes"], "free_text": "maybe" },
            { "question_id": "q2", "selected": [], "free_text": "later" },
        ]))
    );
    assert_eq!(
        answer_payload(&questions, Some(&json!({ "a": "Yes" }))),
        None
    );
    let single = meta(json!({ "questions": [{ "id": "a", "options": [] }] }));
    assert_eq!(
        answer_payload(&single, Some(&json!(" hi "))),
        Some(json!([{ "question_id": "a", "selected": [], "free_text": "hi" }]))
    );
    assert_eq!(answer_payload(&single, None), None);
}

#[test]
fn declines_use_the_desktop_markers_per_input_kind() {
    let questions = meta(json!({ "questions": [
        { "id": "a", "inputKind": "credential" },
        { "id": "b", "inputKind": "secret_env_token_grant" },
        { "inputKind": "share_confirm" },
        { "id": "d" },
    ] }));
    let got = decline_payload(&questions);
    assert_eq!(got[0]["selected"], json!(["credential_declined"]));
    assert_eq!(got[1]["selected"], json!(["secret_env_declined"]));
    assert_eq!(got[2]["question_id"], "q3");
    assert_eq!(got[2]["selected"], json!(["share_cancelled"]));
    assert_eq!(got[3]["free_text"], PHONE_DECLINE_TEXT);
    let empty = decline_payload(&Map::new());
    assert_eq!(
        empty,
        json!([{ "question_id": "q1", "selected": [], "free_text": PHONE_DECLINE_TEXT }])
    );
}

#[test]
fn unknown_cards_resolve_to_not_found() {
    assert!(card("missing-card").is_none());
}
