use super::*;

fn question(id: &str, source_kind: &str, card_kind: Option<&str>, status: &str) -> ThreadQuestion {
    ThreadQuestion {
        id: id.into(),
        master_thread_id: "master-1".into(),
        no: 1,
        source_kind: source_kind.into(),
        source_thread_id: "src-1".into(),
        source_turn_id: "turn-1".into(),
        source_message_id: None,
        source_seq_no: None,
        source_turn_no: None,
        source_excerpt: None,
        source_title: None,
        via_card_id: None,
        card_kind: card_kind.map(str::to_owned),
        title: "选哪个方案".into(),
        body: String::new(),
        options: Vec::new(),
        answer_to_thread_id: "src-1".into(),
        status: status.into(),
        answer_text: None,
        answer_option: None,
        answered_at_ms: None,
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

fn pending(id: &str) -> ThreadQuestion {
    question(id, "slave_agent", None, STATUS_PENDING)
}

#[test]
fn only_plain_pending_questions_are_pushable() {
    assert!(is_pushable(&pending("q1")));
    assert!(is_pushable(&question(
        "q2",
        "user",
        Some(""),
        STATUS_PENDING
    )));
    assert!(!is_pushable(&question(
        "q3",
        "slave_agent",
        None,
        "answered"
    )));
    assert!(!is_pushable(&question(
        "q4",
        "slave_agent",
        Some("confirm"),
        STATUS_PENDING
    )));
    assert!(!is_pushable(&question(
        "q5",
        SOURCE_KIND_AGENT_CONFIRM,
        None,
        STATUS_PENDING
    )));
    assert!(!is_pushable(&question(
        "q6",
        SOURCE_KIND_AGENT_CARD,
        None,
        STATUS_PENDING
    )));
}

#[test]
fn first_read_is_only_a_baseline() {
    let mut known = Known::default();
    assert!(known.absorb(None).is_empty(), "a failed read is ignored");
    assert!(known.absorb(Some(vec![pending("old")])).is_empty());
    let events = known.absorb(Some(vec![pending("old"), pending("new")]));
    assert_eq!(events.len(), 1);
    let event = &events[0];
    assert_eq!(event.kind, AttentionKind::DecisionPending);
    assert_eq!(event.thread_id, "master-1");
    assert_eq!(event.need_id.as_deref(), Some("d:new"));
    assert_eq!(event.dedupe_key, "decision:new");
    assert_eq!(event.title_hint, None);
    assert!(known.absorb(Some(vec![pending("new")])).is_empty());
}

#[test]
fn failed_reads_keep_the_baseline_and_mirrors_never_push() {
    let mut known = Known::default();
    known.absorb(Some(Vec::new()));
    assert!(known.absorb(None).is_empty());
    let mirror = question("m1", SOURCE_KIND_AGENT_CARD, None, STATUS_PENDING);
    let events = known.absorb(Some(vec![mirror, pending("q1")]));
    let needs: Vec<_> = events.iter().filter_map(|e| e.need_id.as_deref()).collect();
    assert_eq!(needs, ["d:q1"]);
}
