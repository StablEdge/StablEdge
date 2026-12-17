use super::*;

#[test]
fn consecutive_text_of_one_kind_merges_into_one_segment() {
    let mut transcript = TurnTranscript::default();
    transcript.push_text(SEG_THINKING, "先");
    transcript.push_text(SEG_THINKING, "想想");
    transcript.push_text(SEG_FINAL, "答案");
    let kinds: Vec<_> = transcript
        .segments()
        .iter()
        .map(|segment| (segment.seg_type, segment.content.as_str()))
        .collect();
    assert_eq!(
        kinds,
        vec![(SEG_THINKING, "先想想"), (SEG_FINAL, "答案")],
        "同类文本要并段，否则一次思考会碎成几十个气泡"
    );
}

#[test]
fn reply_takes_only_the_final_text() {
    let mut transcript = TurnTranscript::default();
    transcript.push_text(SEG_THINKING, "内心戏");
    transcript.push_tool_call(Some("call-1"), "shell_execute", "{\"cmd\":\"ls\"}");
    transcript.push_tool_result(Some("call-1"), "shell_execute", "a.txt");
    transcript.push_text(SEG_FINAL, "只有这句");
    assert_eq!(transcript.reply(64), "只有这句");
}

#[test]
fn reply_stops_at_the_cap() {
    let mut transcript = TurnTranscript::default();
    transcript.push_text(SEG_FINAL, &"字".repeat(10));
    transcript.push_text(SEG_TOOL_CALL, "x");
    transcript.push_text(SEG_FINAL, &"尾".repeat(10));
    let reply = transcript.reply(12);
    assert_eq!(reply.chars().count(), 12);
    assert!(reply.starts_with(&"字".repeat(10)));
}

#[test]
fn tool_call_updates_in_place_so_one_call_is_one_card() {
    let mut transcript = TurnTranscript::default();
    transcript.push_tool_call(Some("call-1"), "", "{\"pa");
    transcript.push_tool_call(Some("call-1"), "file_read", "{\"path\":\"a\"}");
    let calls: Vec<_> = transcript
        .segments()
        .iter()
        .filter(|segment| segment.seg_type == SEG_TOOL_CALL)
        .collect();
    assert_eq!(calls.len(), 1, "tool_delta 与 tool_start 是同一次调用");
    assert_eq!(calls[0].content, "{\"path\":\"a\"}");
    assert_eq!(calls[0].tool_name.as_deref(), Some("file_read"));
}

#[test]
fn call_and_result_share_a_tool_call_id() {
    let mut transcript = TurnTranscript::default();
    transcript.push_tool_call(Some("call-9"), "file_read", "{}");
    transcript.push_tool_result(Some("call-9"), "file_read", "内容");
    // 配对靠 toolCallId；对不上时前端会把调用与结果画成两张孤卡。
    let ids: Vec<_> = transcript
        .segments()
        .iter()
        .map(|segment| segment.tool_call_id.as_deref())
        .collect();
    assert_eq!(ids, vec![Some("call-9"), Some("call-9")]);
}

#[test]
fn results_without_a_call_id_attach_to_the_open_call() {
    let mut transcript = TurnTranscript::default();
    transcript.push_tool_call(None, "file_read", "{}");
    transcript.push_tool_call(None, "shell_execute", "{}");
    transcript.push_tool_result(None, "shell_execute", "结果二");
    transcript.push_tool_result(None, "file_read", "结果一");
    let paired: Vec<_> = transcript
        .segments()
        .iter()
        .map(|segment| (segment.seg_type, segment.tool_call_id.as_deref().unwrap()))
        .collect();
    // 两次调用各自成卡，结果按"最近的未结项"回填：先结第二次，再结第一次。
    assert_eq!(
        paired,
        vec![
            (SEG_TOOL_CALL, "call-1"),
            (SEG_TOOL_CALL, "call-2"),
            (SEG_TOOL_RESULT, "call-2"),
            (SEG_TOOL_RESULT, "call-1"),
        ]
    );
}

#[test]
fn oversized_tool_output_is_clamped_with_a_marker() {
    let mut transcript = TurnTranscript::default();
    transcript.push_tool_result(
        Some("call-1"),
        "file_read",
        &"x".repeat(MAX_TOOL_CONTENT_CHARS * 2),
    );
    let stored = &transcript.segments()[0].content;
    assert!(stored.ends_with(TRUNCATION_MARKER));
    assert_eq!(
        stored.chars().count(),
        MAX_TOOL_CONTENT_CHARS + TRUNCATION_MARKER.chars().count()
    );
}

#[test]
fn flush_triggers_on_structure_immediately_and_on_text_in_batches() {
    let mut transcript = TurnTranscript::default();
    transcript.push_text(SEG_FINAL, "短");
    assert!(!transcript.should_flush(), "几个字不值得写一次库");
    transcript.push_tool_call(Some("call-1"), "file_read", "{}");
    assert!(transcript.should_flush(), "新工具卡片要立刻可见");
    transcript.mark_flushed();
    assert!(!transcript.should_flush());
    transcript.push_text(SEG_FINAL, &"字".repeat(TEXT_FLUSH_CHARS));
    assert!(transcript.should_flush(), "攒够一段就该让桌面端看见");
}

#[test]
fn a_short_text_still_flushes_once_it_has_waited_long_enough() {
    let mut transcript = TurnTranscript::default();
    transcript.push_text(SEG_FINAL, "短");
    transcript.dirty_since = std::time::Instant::now().checked_sub(TEXT_FLUSH_AFTER);
    // 流式回复靠这些快照往渠道推；只按字数，几百字的回答直到结束都不会推一次。
    assert!(transcript.should_flush());
    transcript.mark_flushed();
    assert!(!transcript.should_flush());
}

#[test]
fn a_pushed_segment_flushes_immediately_and_splits_text() {
    let mut transcript = TurnTranscript::default();
    transcript.push_text(SEG_FINAL, "先回一句");
    transcript.push_segment(TurnSegment::user("送达".to_owned(), serde_json::json!({})));
    // 送达段是结构性变化：要立刻落库，桌面端才看得见「轮中送达」。
    assert!(transcript.should_flush());
    transcript.push_text(SEG_FINAL, "结论");
    let shape: Vec<_> = transcript
        .segments()
        .iter()
        .map(|segment| (segment.seg_type, segment.content.as_str()))
        .collect();
    // 送达之后的回答另起一段，不能并进送达之前那段回答里。
    assert_eq!(
        shape,
        vec![
            (SEG_FINAL, "先回一句"),
            ("user", "送达"),
            (SEG_FINAL, "结论")
        ]
    );
    // 发回渠道的仍只有回答。
    assert_eq!(transcript.reply(64), "先回一句结论");
}
