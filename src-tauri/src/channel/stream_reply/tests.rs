use super::*;

const LONG: &str = "这是一段已经足够长、值得先发出去的回复开头内容";

#[test]
fn a_short_opening_waits_instead_of_flashing_a_fragment() {
    let pacer = Pacer::default();
    assert_eq!(pacer.next("好的", Instant::now()), Step::Wait);
    assert_eq!(pacer.next(LONG, Instant::now()), Step::Send);
}

#[test]
fn edits_are_spaced_out_and_capped_below_the_provider_limit() {
    let start = Instant::now();
    let mut pacer = Pacer {
        message_id: Some("om-1".into()),
        ..Pacer::default()
    };
    pacer.record(LONG, start, true);
    let longer = format!("{LONG}，然后继续");
    assert_eq!(
        pacer.next(&longer, start + Duration::from_millis(500)),
        Step::Wait
    );
    let later = start + PUSH_INTERVAL;
    assert_eq!(pacer.next(&longer, later), Step::Edit("om-1".into()));
    // 中途改够了就只等收尾：飞书第 21 次改写会被拒，那时对面就停在半截了。
    pacer.edits = MAX_PARTIAL_EDITS;
    assert_eq!(pacer.next(&longer, later), Step::Wait);
    assert_eq!(pacer.target().as_deref(), Some("om-1"));
}

#[test]
fn unchanged_text_is_not_pushed_again() {
    let start = Instant::now();
    let mut pacer = Pacer {
        message_id: Some("om-1".into()),
        ..Pacer::default()
    };
    pacer.record(LONG, start, true);
    assert_eq!(pacer.next(LONG, start + PUSH_INTERVAL * 2), Step::Wait);
}

#[test]
fn a_failed_push_stops_the_stream_and_hands_the_reply_back() {
    let start = Instant::now();
    let mut pacer = Pacer {
        message_id: Some("om-1".into()),
        ..Pacer::default()
    };
    pacer.record(LONG, start, false);
    assert_eq!(
        pacer.next("再多一点", start + PUSH_INTERVAL * 2),
        Step::Wait
    );
    // 收尾不再改那条半截消息，而是交给普通回复另发全文。
    assert_eq!(pacer.target(), None);
}

#[test]
fn only_in_progress_pushes_are_flagged_partial() {
    assert_eq!(partial_message("半截")[PARTIAL_FLAG], true);
    assert!(text_message("全文").get(PARTIAL_FLAG).is_none());
}

#[test]
fn the_streamed_text_is_the_reply_only() {
    let segments = vec![
        TurnSegment::text("thinking", "内部推理".into()),
        TurnSegment::text(SEG_FINAL, "先说".into()),
        TurnSegment::text("tool_call", "{}".into()),
        TurnSegment::text(SEG_FINAL, "后说".into()),
    ];
    // 推理与工具输出不该出现在别人的 IM 里，流式也一样。
    assert_eq!(reply_text(&segments), "先说后说");
}
