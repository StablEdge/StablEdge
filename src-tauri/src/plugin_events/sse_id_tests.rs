//! SSE 事件 id：不带 `id:` 的事件不得沿用上一条事件的 id（否则收件箱按 id 去重会把它丢掉）。
//! 另有逐行解析的基本用例（拆出 `sse_event.rs` 后从 `plugin_events.rs` 挪来，内容未改）。

use super::SseEvent;
use serde_json::Value;

fn feed(event: &mut SseEvent, lines: &[&[u8]]) -> Option<Value> {
    for line in lines {
        event.consume_line(line).expect("line");
    }
    event.take_payload()
}

#[test]
fn event_without_id_does_not_inherit_previous_id() {
    let mut event = SseEvent::default();
    let first = feed(&mut event, &[b"id: 7", b"data: a"]).expect("first");
    assert_eq!(first["id"], "7");
    let second = feed(&mut event, &[b"data: b"]).expect("second");
    assert!(second["id"].is_null(), "不带 id 的事件负载里 id 必须为空");
    assert_eq!(second["data"], "b");
    let third = feed(&mut event, &[b"id: 8", b"data: c"]).expect("third");
    assert_eq!(third["id"], "8");
}

#[test]
fn id_line_without_data_does_not_leak_into_next_event() {
    let mut event = SseEvent::default();
    assert!(feed(&mut event, &[b"id: 9"]).is_none());
    let next = feed(&mut event, &[b"data: x"]).expect("next");
    assert!(next["id"].is_null());
}

#[test]
fn sse_parser_joins_data_and_preserves_event_metadata() {
    let mut event = SseEvent::default();
    event.consume_line(b"id: 42").unwrap();
    event.consume_line(b"event: update").unwrap();
    event.consume_line(b"data: {\"ok\":").unwrap();
    event.consume_line(b"data: true}").unwrap();
    let payload = event.take_payload().unwrap();
    assert_eq!(payload["type"], "update");
    assert_eq!(payload["id"], "42");
    assert_eq!(payload["data"]["ok"], true);
}
