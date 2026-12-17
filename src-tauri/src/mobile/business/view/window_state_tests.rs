use serde_json::json;

use super::super::types::frame;
use super::super::{ThreadInput, ThreadMeta};
use super::*;

const THREAD: &str = "t1";

fn input(streaming: bool) -> BridgeInput {
    let meta = ThreadMeta {
        id: THREAD.to_owned(),
        title: "T".to_owned(),
        ..ThreadMeta::default()
    };
    let thread = ThreadInput {
        meta,
        streaming,
        ..ThreadInput::default()
    };
    BridgeInput {
        threads: vec![thread],
        ..BridgeInput::default()
    }
}

fn ids(list: &[&str]) -> Vec<String> {
    list.iter().map(|id| (*id).to_owned()).collect()
}

fn sent_to(out: &[Outgoing], kind: &str) -> Vec<Option<String>> {
    let matching = out.iter().filter(|o| o.frame.kind == kind);
    matching.map(|o| o.device.clone()).collect()
}

fn to(device: &str) -> Option<String> {
    Some(device.to_owned())
}

#[test]
fn stale_and_duplicate_seq_are_dropped() {
    let mut window = WindowProjection::default();
    assert!(window.accept(5));
    assert!(!window.accept(5));
    assert!(!window.accept(4));
    assert!(window.accept(6));
}

#[test]
fn arrivals_get_a_snapshot_and_keep_arrival_order() {
    let mut window = WindowProjection::default();
    let out = window.apply(input(false), ids(&["a"]), Vec::new(), 0);
    assert_eq!(sent_to(&out, frame::SNAPSHOT), [to("a")]);
    // 连接表无序：后来的 b 排在 a 后面。
    let out = window.apply(input(false), ids(&["b", "a"]), Vec::new(), 10);
    assert_eq!(sent_to(&out, frame::SNAPSHOT), [to("b")]);
    assert_eq!(window.online, ids(&["a", "b"]));
    assert_eq!(window.input.online, ids(&["a", "b"]));
}

#[test]
fn a_phone_that_left_and_came_back_gets_a_fresh_snapshot() {
    let mut window = WindowProjection::default();
    window.apply(input(false), ids(&["a"]), Vec::new(), 0);
    assert!(window
        .apply(input(false), Vec::new(), Vec::new(), 10)
        .is_empty());
    let out = window.apply(input(false), ids(&["a"]), Vec::new(), 20);
    assert_eq!(sent_to(&out, frame::SNAPSHOT), [to("a")]);
}

#[test]
fn sync_sends_exactly_one_snapshot() {
    let mut window = WindowProjection::default();
    window.apply(input(false), ids(&["a"]), Vec::new(), 0);
    let sync = |device: &str| BridgeAction::Snapshot {
        device_id: device.to_owned(),
    };
    let out = window.apply(input(false), ids(&["a"]), vec![sync("a")], 10);
    assert_eq!(sent_to(&out, frame::SNAPSHOT), [to("a")]);
    // 刚上线又发 sync：投影时已经给过一份，不再重发。
    let out = window.apply(input(false), ids(&["a", "b"]), vec![sync("b")], 20);
    assert_eq!(sent_to(&out, frame::SNAPSHOT), [to("b")]);
}

#[test]
fn changes_are_merged_and_flushed_after_the_interval() {
    let mut window = WindowProjection::default();
    window.apply(input(false), ids(&["a"]), Vec::new(), 0);
    assert_eq!(window.dirty_since, None);
    window.apply(input(false), ids(&["a"]), Vec::new(), 100);
    window.apply(input(false), ids(&["a"]), Vec::new(), 300);
    assert_eq!(window.dirty_since, Some(100));
    assert_eq!(window.next_wake_ms(300), Some(100 + FLUSH_EVERY_MS));
    window.tick(100 + FLUSH_EVERY_MS - 1);
    assert_eq!(window.dirty_since, Some(100));
    window.tick(100 + FLUSH_EVERY_MS);
    assert_eq!(window.dirty_since, None);
    assert_eq!(window.next_wake_ms(100 + FLUSH_EVERY_MS), None);
}

#[test]
fn streaming_threads_tick_appends_on_the_interval() {
    let mut window = WindowProjection::default();
    window.apply(input(true), ids(&["a"]), Vec::new(), 0);
    assert_eq!(window.next_wake_ms(0), Some(0));
    window.tick(0);
    assert_eq!(window.appended, Some(0));
    assert_eq!(window.next_wake_ms(0), Some(APPEND_EVERY_MS));
    window.tick(APPEND_EVERY_MS - 1);
    assert_eq!(window.appended, Some(0));
    window.tick(APPEND_EVERY_MS);
    assert_eq!(window.appended, Some(APPEND_EVERY_MS));
}

#[test]
fn open_and_close_maintain_viewing() {
    let mut window = WindowProjection::default();
    window.apply(input(false), ids(&["a"]), Vec::new(), 0);
    let open = BridgeAction::Open {
        device_id: "a".to_owned(),
        conversation_id: THREAD.to_owned(),
    };
    let out = window.apply(input(false), ids(&["a"]), vec![open], 10);
    assert_eq!(sent_to(&out, frame::MESSAGES), [to("a")]);
    assert_eq!(
        window.input.viewing.get("a").map(String::as_str),
        Some(THREAD)
    );
    let close = |conversation: &str| BridgeAction::Close {
        device_id: "a".to_owned(),
        conversation_id: conversation.to_owned(),
    };
    window.apply(input(false), ids(&["a"]), vec![close("other")], 20);
    assert!(window.viewing.contains_key("a"));
    window.apply(input(false), ids(&["a"]), vec![close(THREAD)], 30);
    assert!(window.input.viewing.is_empty());
    let missing = BridgeAction::Open {
        device_id: "a".to_owned(),
        conversation_id: "gone".to_owned(),
    };
    let out = window.apply(input(false), ids(&["a"]), vec![missing], 40);
    assert!(sent_to(&out, frame::MESSAGES).is_empty());
}

#[test]
fn phones_that_go_offline_stop_viewing() {
    let mut window = WindowProjection::default();
    let open = BridgeAction::Open {
        device_id: "a".to_owned(),
        conversation_id: THREAD.to_owned(),
    };
    window.apply(input(false), ids(&["a"]), vec![open], 0);
    window.apply(input(false), ids(&["b"]), Vec::new(), 10);
    assert!(window.input.viewing.is_empty());
}

#[test]
fn nobody_online_means_no_work() {
    let mut window = WindowProjection::default();
    assert!(window
        .apply(input(true), Vec::new(), Vec::new(), 0)
        .is_empty());
    assert!(window.tick(FLUSH_EVERY_MS).is_empty());
    assert_eq!(window.next_wake_ms(0), None);
    assert_eq!(window.take_needs_changed(), None);
}

#[test]
fn only_phone_actions_name_a_device() {
    let snapshot = BridgeAction::Snapshot {
        device_id: "a".to_owned(),
    };
    assert_eq!(snapshot.device_id(), Some("a"));
    let watch = BridgeAction::Watch {
        conversation_id: THREAD.to_owned(),
    };
    assert_eq!(watch.device_id(), None);
}

#[test]
fn actions_use_snake_case_tags() {
    let raw = json!({ "type": "declined_by_phone", "need_id": "q:1" });
    let action: BridgeAction = serde_json::from_value(raw).unwrap_or(BridgeAction::Watch {
        conversation_id: String::new(),
    });
    let expected = BridgeAction::DeclinedByPhone {
        need_id: "q:1".to_owned(),
    };
    assert_eq!(action, expected);
}

/// 窗口切回自己投影（`ts`）：宿主丢掉这份投影、不再出帧，seq 仍单调。
#[test]
fn release_drops_projection_and_ignores_input() {
    let mut window = WindowProjection::default();
    assert!(window.accept(1));
    window.apply(input(true), ids(&["a"]), Vec::new(), 0);
    let release: Option<BridgeAction> = serde_json::from_value(json!({ "type": "release" })).ok();
    assert_eq!(release, Some(BridgeAction::Release));
    assert!(BridgeAction::releases(&[BridgeAction::Release]));
    assert!(!BridgeAction::releases(&[]));
    assert_eq!(BridgeAction::Release.device_id(), None);
    let out = window.apply(input(true), ids(&["a"]), vec![BridgeAction::Release], 10);
    assert!(out.is_empty());
    assert!(window.online.is_empty() && window.input.threads.is_empty());
    assert_eq!(window.next_wake_ms(10), None);
    assert!(window.tick(FLUSH_EVERY_MS).is_empty());
    assert!(!window.accept(1), "seq survives the release");
}
