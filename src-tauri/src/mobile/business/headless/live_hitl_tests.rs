use serde_json::json;

use super::*;

#[test]
fn permission_cards_copy_the_frame_fields_the_projection_reads() {
    let frame = json!({
        "approval_id": "ap1", "tool_name": "shell", "tool_input": { "command": "ls" },
        "timeout_seconds": 30, "subagent_name": "worker", "approval_scope": "single_call",
        "turn_wide_allowed": true, "risk_level": "",
    });
    let card = card_of(KIND_PERMISSION, &frame, 2).expect("card");
    assert_eq!(card.raw_id, "ap1");
    assert!(!card.is_question());
    assert!(card.pending());
    let meta = &card.metadata;
    assert_eq!(meta["toolName"], "shell");
    assert_eq!(meta["toolInput"], json!({ "command": "ls" }));
    assert_eq!(meta["timeoutSeconds"], 30);
    assert_eq!(meta["subagentLabel"], "worker");
    assert_eq!(meta["approvalScope"], "single_call");
    assert_eq!(meta["turnWideAllowed"], true);
    assert!(
        !meta.contains_key("riskLevel"),
        "empty strings are left out"
    );
    assert!(card_of(KIND_PERMISSION, &json!({}), 0).is_none());
    assert!(card_of("token", &frame, 0).is_none());
}

#[test]
fn question_cards_number_questions_and_keep_labelled_options() {
    let frame = json!({
        "question_id": "qq1",
        "questions": [
            { "question": "Pick", "options": [{ "label": "A" }, { "nolabel": 1 }],
              "allow_multiple": true, "input_kind": "secret_env" },
            { "id": "named", "question": "Why" },
            { "options": [] },
        ],
    });
    let card = card_of(KIND_QUESTION, &frame, 0).expect("card");
    assert!(card.is_question());
    let questions = card.metadata["questions"].as_array().expect("questions");
    assert_eq!(questions.len(), 2, "questions without text are skipped");
    assert_eq!(questions[0]["id"], "q1");
    assert_eq!(questions[0]["options"], json!([{ "label": "A" }]));
    assert_eq!(questions[0]["inputKind"], "secret_env");
    assert_eq!(questions[1]["id"], "named");
    assert_eq!(card.metadata["question"], "Pick");
    assert_eq!(card.metadata["allowMultiple"], true);
}

#[test]
fn a_single_question_frame_becomes_one_question() {
    let frame = json!({ "question_id": "qq2", "question": "Sure?", "options": [{ "label": "Y" }] });
    let card = card_of(KIND_QUESTION, &frame, 0).expect("card");
    assert_eq!(card.metadata["questions"][0]["id"], "q1");
    assert_eq!(card.metadata["questions"][0]["question"], "Sure?");
}

#[test]
fn answered_and_expired_cards_are_no_longer_pending() {
    let mut cards = vec![
        card_of(
            KIND_QUESTION,
            &json!({ "question_id": "a", "question": "?" }),
            0,
        )
        .expect("a"),
        card_of(
            KIND_QUESTION,
            &json!({ "question_id": "b", "question": "?" }),
            0,
        )
        .expect("b"),
        card_of(KIND_PERMISSION, &json!({ "approval_id": "c" }), 0).expect("c"),
    ];
    cards[0].metadata.insert("answer".into(), Value::from("{}"));
    cards[2]
        .metadata
        .insert("status".into(), Value::from("approved"));
    assert!(!cards[0].pending());
    assert!(cards[1].pending());
    assert!(!cards[2].pending());
    drop_pending(&mut cards);
    let left: Vec<&str> = cards.iter().map(|card| card.raw_id.as_str()).collect();
    assert_eq!(left, vec!["a", "c"]);
}

#[test]
fn truthiness_follows_javascript() {
    assert!(!truthy(None));
    assert!(!truthy(Some(&Value::Null)));
    assert!(!truthy(Some(&json!(""))));
    assert!(!truthy(Some(&json!(0))));
    assert!(truthy(Some(&json!("x"))));
    assert!(truthy(Some(&json!({}))));
}
