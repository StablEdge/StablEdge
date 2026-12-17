use std::cell::{Cell, RefCell};

use super::super::constants::sse;
use super::super::headless_frames::CALL_DEFERRED_TOOL_NAME;
use super::super::headless_transcript::SEG_FINAL;
use super::super::stream_midround::{DELIVERY_FRAME_TYPE, LEDGER_FIELD};
use super::*;
use crate::commands::storage::channel_midround::delivery_id_of;
use crate::commands::storage::plan_segments::status;

fn feed(frames: &[&str]) -> TurnTranscript {
    let mut transcript = TurnTranscript::default();
    for frame in frames {
        consume_frame(frame, &mut transcript);
    }
    transcript
}

#[test]
fn the_channel_reply_is_tokens_only_and_stops_at_done() {
    let mut transcript = TurnTranscript::default();
    for frame in [
        "data: {\"type\":\"token\",\"content\":\"你\"}",
        "data: {\"type\":\"thinking\",\"content\":\"内部推理\"}",
        "data: {\"type\":\"token\",\"content\":\"好\"}",
    ] {
        assert!(matches!(
            consume_frame(frame, &mut transcript),
            FrameOutcome::Continue
        ));
    }
    assert!(matches!(
        consume_frame("data: {\"type\":\"done\"}", &mut transcript),
        FrameOutcome::Done
    ));
    // 发给对面的只有结论：推理过程不该出现在别人的 IM 里。
    assert_eq!(transcript.reply(MAX_REPLY_CHARS), "你好");
}

#[test]
fn the_desktop_record_keeps_thinking_and_tool_frames() {
    let transcript = feed(&[
        "data: {\"type\":\"thinking\",\"content\":\"先看文件\"}",
        "data: {\"type\":\"tool_start\",\"call_id\":\"c1\",\"tool\":\"file_read\",\"input\":\"{\\\"path\\\":\\\"a\\\"}\"}",
        "data: {\"type\":\"tool_result\",\"call_id\":\"c1\",\"tool\":\"file_read\",\"output\":\"内容\"}",
        "data: {\"type\":\"token\",\"content\":\"读到了\"}",
    ]);
    let shape: Vec<_> = transcript
        .segments()
        .iter()
        .map(|segment| segment.seg_type)
        .collect();
    // 桌面端要的是这一轮真实发生过什么，顺序也必须与发生顺序一致。
    assert_eq!(
        shape,
        vec!["thinking", "tool_call", "tool_result", "assistant_final"]
    );
    assert_eq!(transcript.reply(MAX_REPLY_CHARS), "读到了");
}

#[test]
fn deferred_tool_start_keeps_the_outer_call() {
    let transcript = feed(&[
        "data: {\"type\":\"tool_start\",\"call_id\":\"c1\",\"tool\":\"office\",\"deferred\":true,\"input\":\"{\\\"path\\\":\\\"a.docx\\\"}\"}",
    ]);
    let segment = &transcript.segments()[0];
    assert_eq!(segment.tool_name.as_deref(), Some(CALL_DEFERRED_TOOL_NAME));
    let input: serde_json::Value = serde_json::from_str(&segment.content).unwrap();
    assert_eq!(
        input,
        serde_json::json!({"name": "office", "arguments": {"path": "a.docx"}})
    );
}

#[test]
fn thinking_blocks_frame_with_redacted_and_signature_only_blocks_is_ignored() {
    let frame = format!(
        "data: {}",
        serde_json::json!({
            "type": sse::THINKING_BLOCKS_TYPE,
            "blocks": [
                {"type": "redacted_thinking", "data": "EmwK+/=\\\"ü", "signature": "sig"},
                {"type": "thinking", "thinking": "", "signature": "sig"},
                {"type": "thinking", "signature": "sig"}
            ]
        })
    );
    let mut transcript = TurnTranscript::default();
    assert!(matches!(
        consume_frame(&frame, &mut transcript),
        FrameOutcome::Continue
    ));
    assert!(transcript.segments().is_empty());
    assert_eq!(transcript.reply(MAX_REPLY_CHARS), "");
}

#[test]
fn an_aborted_done_frame_ends_the_stream_as_aborted() {
    let mut transcript = TurnTranscript::default();
    assert!(matches!(
        consume_frame(
            "data: {\"type\":\"done\",\"reason\":\"aborted\"}",
            &mut transcript
        ),
        FrameOutcome::Aborted
    ));
}

#[test]
fn error_frame_surfaces_message() {
    let mut transcript = TurnTranscript::default();
    let outcome = consume_frame(
        "data: {\"type\":\"error\",\"message\":\"boom\"}",
        &mut transcript,
    );
    match outcome {
        FrameOutcome::Failed(message) => assert_eq!(message, "boom"),
        _ => panic!("error frame must fail the turn"),
    }
}

#[test]
fn non_sse_lines_are_ignored() {
    let transcript = feed(&[": keep-alive", "data: not-json"]);
    assert!(transcript.is_empty());
}

// ---- 轮中送达（headless / 渠道轮落段） ----

fn delivery(id: &str) -> serde_json::Value {
    serde_json::json!({
        "type": DELIVERY_FRAME_TYPE,
        "schema_version": super::super::generated_midround_delivery::SCHEMA_VERSION,
        "delivery_id": id,
        "system_origin": "subagent_results",
        "content": format!("结论 {id}"),
        "model_content": format!("<m>结论 {id}</m>"),
        "worker_ids": ["w1"],
    })
}

type Chunk = Result<Vec<u8>, std::io::Error>;

fn frame(event: &serde_json::Value) -> Chunk {
    Ok(format!("data: {event}\n\n").into_bytes())
}

fn token(content: &str) -> Chunk {
    frame(&serde_json::json!({ "type": "token", "content": content }))
}

fn terminal(kind: &str, ledger: Vec<serde_json::Value>) -> Chunk {
    frame(&serde_json::json!({ "type": kind, "message": "boom", LEDGER_FIELD: ledger }))
}

/// 跑一遍 `collect_reply`：返回 (回复, 最后一次快照, recover 被调用次数)。
async fn run(
    chunks: Vec<Chunk>,
    recovered: Vec<serde_json::Value>,
) -> (Result<String, String>, Vec<TurnSegment>, usize) {
    let last = RefCell::new(Vec::new());
    let recover_calls = Cell::new(0usize);
    let reply = collect_reply(
        futures_util::stream::iter(chunks),
        |segments| {
            *last.borrow_mut() = segments;
            async {}
        },
        || {
            recover_calls.set(recover_calls.get() + 1);
            async move { recovered }
        },
    )
    .await;
    (reply, last.into_inner(), recover_calls.get())
}

fn delivered(segments: &[TurnSegment]) -> Vec<&str> {
    segments.iter().filter_map(delivery_id_of).collect()
}

#[tokio::test]
async fn a_delivery_frame_is_recorded_and_the_reply_stays_final_text_only() {
    let chunks = vec![
        token("先回一句"),
        frame(&delivery("d1")),
        token("结论"),
        terminal(sse::DONE_TYPE, vec![delivery("d1")]),
    ];
    let (reply, segments, recover_calls) = run(chunks, Vec::new()).await;
    // 渠道对面只收到回答；送达段只进桌面端记录，而且只落一段。
    assert_eq!(reply.as_deref(), Ok("先回一句结论"));
    let shape: Vec<_> = segments.iter().map(|segment| segment.seg_type).collect();
    assert_eq!(shape, vec![SEG_FINAL, "user", SEG_FINAL]);
    assert_eq!(delivered(&segments), vec!["d1"]);
    assert_eq!(recover_calls, 0, "正常收尾不该再查账本");
}

#[tokio::test]
async fn a_lost_delivery_frame_is_backfilled_from_the_done_ledger() {
    let chunks = vec![token("答"), terminal(sse::DONE_TYPE, vec![delivery("d2")])];
    let (reply, segments, _) = run(chunks, Vec::new()).await;
    assert_eq!(reply.as_deref(), Ok("答"));
    assert_eq!(delivered(&segments), vec!["d2"]);
}

#[tokio::test]
async fn the_error_frame_ledger_is_recorded_before_failing() {
    let chunks = vec![terminal(sse::ERROR_TYPE, vec![delivery("d3")])];
    let (reply, segments, recover_calls) = run(chunks, Vec::new()).await;
    assert_eq!(reply, Err("sidecar: boom".to_owned()));
    assert_eq!(delivered(&segments), vec!["d3"]);
    assert_eq!(recover_calls, 0);
}

#[tokio::test]
async fn eof_without_a_terminal_frame_recovers_from_the_ledger_once() {
    let chunks = vec![frame(&delivery("d1")), token("半截")];
    let recovered = vec![delivery("d1"), delivery("d2")];
    let (reply, segments, recover_calls) = run(chunks, recovered).await;
    assert_eq!(reply.as_deref(), Ok("半截"));
    assert_eq!(recover_calls, 1);
    // d1 已有段不重复；d2 只在账本里，补在末尾。
    assert_eq!(delivered(&segments), vec!["d1", "d2"]);
    assert_eq!(delivery_id_of(segments.last().unwrap()), Some("d2"));
}

#[tokio::test]
async fn a_read_error_recovers_and_still_fails_the_turn() {
    let chunks = vec![token("半截"), Err(std::io::Error::other("reset"))];
    let (reply, segments, recover_calls) = run(chunks, vec![delivery("d4")]).await;
    assert_eq!(reply, Err("stream: reset".to_owned()));
    assert_eq!(recover_calls, 1);
    assert_eq!(delivered(&segments), vec!["d4"]);
}

// ---- 执行轮的方案收尾（与 TUI `run_turn` 同口径） ----

fn plan_execution() -> Chunk {
    frame(&serde_json::json!({
        "type": "plan_execute_started",
        "plan": {"plan_id": "p1", "title": "Ship", "status": status::AWAITING_CONFIRMATION},
    }))
}

fn executed_plan_status(segments: &[TurnSegment]) -> serde_json::Value {
    segments[0].metadata.as_ref().expect("plan metadata")["plan"]["status"].clone()
}

#[tokio::test]
async fn an_aborted_execution_turn_is_not_settled_as_success() {
    let aborted = frame(&serde_json::json!({"type": "done", "reason": "aborted"}));
    let (_, segments, recover_calls) = run(vec![plan_execution(), aborted], Vec::new()).await;
    // 中止帧也是收尾帧：不再查账本，但方案回退待确认，不能写成已交付。
    assert_eq!(recover_calls, 0);
    assert_eq!(
        executed_plan_status(&segments),
        status::AWAITING_CONFIRMATION
    );

    let done = frame(&serde_json::json!({"type": "done"}));
    let (_, segments, _) = run(vec![plan_execution(), done], Vec::new()).await;
    assert_eq!(executed_plan_status(&segments), status::HANDED_OFF);
}
