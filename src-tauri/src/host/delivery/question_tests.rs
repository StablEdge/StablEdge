use super::*;

fn question(no: i64, option: Option<&str>, text: Option<&str>) -> ThreadQuestion {
    ThreadQuestion {
        id: format!("q{no}"),
        master_thread_id: "master".into(),
        no,
        source_kind: "master_agent".into(),
        source_thread_id: "src".into(),
        source_turn_id: "turn-1".into(),
        source_message_id: None,
        source_seq_no: None,
        source_turn_no: Some(4),
        source_excerpt: None,
        source_title: None,
        via_card_id: None,
        card_kind: None,
        title: "选哪个".into(),
        body: "说明".into(),
        options: vec![],
        answer_to_thread_id: "target".into(),
        status: "answered".into(),
        answer_text: text.map(str::to_owned),
        answer_option: option.map(str::to_owned),
        answered_at_ms: Some(1),
        delivery_attempts: 0,
        delivery_error: None,
        delivered_at_ms: None,
        delivered_segment_id: None,
        void_by: None,
        void_reason: None,
        revision: 1,
        created_at_ms: 0,
        updated_at_ms: 0,
    }
}

#[test]
fn body_matches_frontend_compose() {
    let questions = [
        question(1, Some(" A "), Some(" 理由 ")),
        question(2, None, Some("只写了字")),
        question(3, Some("B"), Some("  ")),
    ];
    assert_eq!(
        answer_body(&questions),
        "Q-1：A\n理由\n\nQ-2：只写了字\n\nQ-3：B"
    );
}

#[test]
fn answer_ref_matches_frontend() {
    let reference = answer_ref(&question(6, Some("A"), None));
    assert_eq!(reference.no, "Q-6");
    assert_eq!(reference.from, "master_agent");
    assert_eq!(reference.turn_no, Some(4));
    assert_eq!(reference.text, "选哪个\n说明");
}

#[test]
fn mirrors_are_filtered() {
    let mut card = question(-1, Some("approved"), None);
    card.card_kind = Some("confirm".into());
    let mut confirm = question(-2, None, None);
    confirm.source_kind = SOURCE_KIND_AGENT_CONFIRM.into();
    assert!(is_mirror(&card));
    assert!(is_mirror(&confirm));
    assert!(!is_mirror(&question(1, Some("A"), None)));
}
