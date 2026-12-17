//! 发往手机的帧经过这里（`service.rs` `push`，两种投影模式共用的唯一出口）：
//!
//! - 分批加载（§6.26）的 `conversation.outline` / `conversation.turns` 回执、`conversation.turn` 与
//!   `conversation.append` 共用宿主进程的一个单调 `cursor`：取 `max(当前毫秒, 上一个 + 1)`。窗口投影由前端
//!   算出的帧也在这里盖号，不会出现两套序列；手机同一轮有两份时留 `cursor` 大的。
//! - 记下最近推出的对话摘要（快照、`conversation.delta`、`conversation.messages` 里的 `conversation`），
//!   `conversation.turns` 的回执带上（§6.26 桌面确认 1）。
use std::collections::HashMap;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Mutex, OnceLock};

use serde_json::Value;

use super::protocol::{types, Frame};

const CURSOR: &str = "cursor";
const SNAPSHOT: &str = "snapshot";
const DELTA: &str = "conversation.delta";
const MESSAGES: &str = "conversation.messages";
const REMOVED: &str = "conversation.removed";

static LAST: AtomicI64 = AtomicI64::new(0);

/// 下一个号：`max(now_ms, last + 1)`，进程内严格递增。
pub(crate) fn next() -> i64 {
    next_at(chrono::Utc::now().timestamp_millis())
}

fn next_at(now: i64) -> i64 {
    let mut last = LAST.load(Ordering::Relaxed);
    loop {
        let candidate = now.max(last + 1);
        match LAST.compare_exchange_weak(last, candidate, Ordering::AcqRel, Ordering::Relaxed) {
            Ok(_) => return candidate,
            Err(seen) => last = seen,
        }
    }
}

fn summaries() -> &'static Mutex<HashMap<String, Value>> {
    static SUMMARIES: OnceLock<Mutex<HashMap<String, Value>>> = OnceLock::new();
    SUMMARIES.get_or_init(Mutex::default)
}

/// 最近推给手机的这条对话的摘要（与 `conversation.messages.conversation` 同形）。
pub(crate) fn summary(conversation_id: &str) -> Option<Value> {
    let cache = summaries().lock().unwrap_or_else(|e| e.into_inner());
    cache.get(conversation_id).cloned()
}

fn remember(items: &[&Value]) {
    let mut cache = summaries().lock().unwrap_or_else(|e| e.into_inner());
    for item in items {
        if let Some(id) = item.get("id").and_then(Value::as_str) {
            cache.insert(id.to_owned(), (*item).clone());
        }
    }
}

fn observe_summaries(frame: &Frame) {
    let body = &frame.body;
    match frame.kind.as_str() {
        SNAPSHOT => {
            let list = body.get("conversations").and_then(Value::as_array);
            remember(
                &list
                    .map(|all| all.iter().collect::<Vec<_>>())
                    .unwrap_or_default(),
            );
        }
        DELTA | MESSAGES => remember(&body.get("conversation").into_iter().collect::<Vec<_>>()),
        REMOVED => {
            if let Some(id) = body.get("conversation_id").and_then(Value::as_str) {
                summaries()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(id);
            }
        }
        _ => {}
    }
}

/// 要盖宿主号的帧：`conversation.turn` 与 `conversation.append`。
fn stamped(kind: &str) -> bool {
    kind == types::CONVERSATION_TURN || kind == types::CONVERSATION_APPEND
}

/// 出站前过一遍：记摘要；要盖号的帧返回盖好号的副本（`cursor` 照旧排在最前），其余返回 `None`。
pub(super) fn observe(frame: &Frame) -> Option<Frame> {
    observe_summaries(frame);
    if !stamped(&frame.kind) {
        return None;
    }
    let Value::Object(rest) = &frame.body else {
        return None;
    };
    let mut body = serde_json::Map::new();
    body.insert(CURSOR.to_owned(), Value::from(next()));
    body.extend(
        rest.iter()
            .filter(|(key, _)| key.as_str() != CURSOR)
            .map(|(key, item)| (key.clone(), item.clone())),
    );
    Some(Frame {
        body: Value::Object(body),
        ..frame.clone()
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn cursors_never_go_backwards_even_when_the_clock_does() {
        let first = next_at(5_000_000_000_000);
        let second = next_at(1);
        assert!(second > first);
        assert!(next() > second);
    }

    #[test]
    fn turn_frames_are_stamped_and_summaries_are_remembered() {
        let turn = Frame::new(
            types::CONVERSATION_TURN,
            json!({"cursor": 3, "conversation_id": "c"}),
        );
        let out = observe(&turn).unwrap();
        assert!(out.body["cursor"].as_i64().unwrap() > 3);
        assert_eq!(out.body.as_object().unwrap().keys().next().unwrap(), CURSOR);
        let delta = Frame::new(
            DELTA,
            json!({"cursor": 1, "conversation": {"id": "fc-1", "title": "t"}}),
        );
        assert!(observe(&delta).is_none());
        assert_eq!(summary("fc-1").unwrap()["title"], "t");
        observe(&Frame::new(REMOVED, json!({"conversation_id": "fc-1"})));
        assert!(summary("fc-1").is_none());
    }
}
