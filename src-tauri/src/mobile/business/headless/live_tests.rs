use serde_json::json;

use super::*;
use crate::commands::agent::constants::sse::{DONE_TYPE, ERROR_TYPE};

fn permission(id: &str) -> Value {
    json!({ "type": "tool_permission_request", "approval_id": id, "tool_name": "shell" })
}

fn live_with(stream: &str, thread: &str, turn: &str) -> Live {
    let mut live = Live::default();
    live.begin(stream, thread.to_owned(), turn.to_owned());
    live
}

#[test]
fn a_turn_collects_cards_and_ends_on_done() {
    let mut live = live_with("s1", "t1", "s1");
    assert!(live.running("t1"));
    assert!(live.running_threads().contains("t1"));
    assert!(live.consume("s1", &permission("ap1")));
    assert!(live.card("ap1").is_some_and(|card| card.pending()));
    assert!(!live.consume("s1", &json!({ "type": "token", "content": "hi" })));
    assert!(live.consume("s1", &json!({ "type": DONE_TYPE })));
    assert!(!live.running("t1"));
    assert!(live.running_threads().is_empty());
    // 收尾时还在等的卡丢掉。
    assert!(live.card("ap1").is_none());
    assert!(!live.failed("t1"));
    // 收尾后的帧不再收。
    assert!(!live.consume("s1", &permission("ap2")));
}

#[test]
fn a_failed_turn_is_retryable_until_the_next_turn_starts() {
    let mut live = live_with("s1", "t1", "s1");
    live.consume("s1", &json!({ "type": ERROR_TYPE, "message": "boom" }));
    assert!(live.failed("t1"));
    live.begin("s2", "t1".to_owned(), "s2".to_owned());
    assert!(!live.failed("t1"));
}

#[test]
fn vanished_streams_end_after_a_grace_period() {
    let mut live = live_with("s1", "t1", "s1");
    let none = HashSet::new();
    live.sweep(&none);
    assert!(
        live.running("t1"),
        "first miss only starts the grace period"
    );
    if let Some(turn) = live.turns.get_mut("s1") {
        turn.missing_since = Some(Instant::now() - VANISH_GRACE);
    }
    live.sweep(&none);
    assert!(!live.running("t1"));
    if let Some(turn) = live.turns.get_mut("s1") {
        turn.ended = Some(Instant::now() - KEEP_ENDED);
    }
    live.sweep(&none);
    assert!(live.threads().is_empty());
}

#[test]
fn overlay_inserts_cards_after_the_segments_seen_so_far() {
    let mut live = live_with("s1", "t1", "other-turn");
    live.consume("s1", &permission("ap1"));
    let stored = vec![
        json!({ "id": "u1", "turnId": "u", "seqNo": 1, "role": "user", "segType": "user" }),
        json!({ "id": "a1", "turnId": "a", "seqNo": 2, "role": "assistant",
            "segType": "assistant_final" }),
    ];
    let merged = live.overlay("t1", stored.clone());
    assert_eq!(merged.len(), 3);
    let card = &merged[2];
    assert_eq!(card["segType"], "tool_permission");
    assert_eq!(card["id"], "live-ap1");
    // 渠道轮次（回合 id 对不上）：卡片挂在前一段的回合下。
    assert_eq!(card["turnId"], "a");
    assert_eq!(card["metadata"]["status"], "pending");
    assert_eq!(live.overlay("t2", stored).len(), 2);
}

#[test]
fn lagging_drops_the_streamed_process() {
    let mut live = live_with("s1", "t1", "s1");
    live.consume("s1", &json!({ "type": "token", "content": "hi" }));
    live.lagged();
    let turn = live.turns.get("s1").expect("turn kept");
    assert!(turn.transcript.segments().is_empty());
    assert!(!turn.mirrors_db());
}
