use super::super::DesktopNotifyKind;
use super::*;

fn identity(tag: &str, thread: &str) -> Option<ToastIdentity> {
    toast_identity(
        Some(tag),
        Some(&DesktopNotifyTarget::Thread {
            thread_id: thread.into(),
            segment_id: None,
        }),
    )
}

fn take(registry: &mut MacRegistry, tag: &str, thread: &str) -> Option<RetractPlan> {
    registry.take(&identity(tag, thread).unwrap())
}

fn content(title: &str, body: &str) -> NoticeContent {
    NoticeContent {
        title: title.into(),
        body: body.into(),
    }
}

#[test]
fn take_returns_rank_among_same_content_in_flight() {
    let mut registry = MacRegistry::new();
    registry.register(identity("plan:t1:1", "t1"), content("方案已生成", "请确认"));
    registry.register(identity("approval:a1", "t1"), content("需要确认", "x"));
    registry.register(identity("plan:t2:1", "t2"), content("方案已生成", "请确认"));

    let plan = take(&mut registry, "plan:t2:1", "t2").unwrap();
    assert_eq!(plan.content, content("方案已生成", "请确认"));
    assert_eq!(plan.rank, 1);
    let plan = take(&mut registry, "plan:t1:1", "t1").unwrap();
    assert_eq!(plan.rank, 0);
    assert_eq!(registry.in_flight(), 1);
}

#[test]
fn take_is_scoped_by_group_and_misses_return_none() {
    let mut registry = MacRegistry::new();
    registry.register(identity("approval:a1", "t1"), content("a", "b"));
    assert!(take(&mut registry, "approval:a1", "t2").is_none());
    assert!(take(&mut registry, "approval:a1", "t1").is_some());
    assert!(take(&mut registry, "approval:a1", "t1").is_none());
}

#[test]
fn register_same_identity_hands_back_the_old_one() {
    let mut registry = MacRegistry::new();
    let (first, replaced) = registry.register(identity("approval:a1", "t1"), content("a", "1"));
    assert!(replaced.is_none());
    let (second, replaced) = registry.register(identity("approval:a1", "t1"), content("a", "2"));
    assert_ne!(first, second);
    assert_eq!(replaced.unwrap().content, content("a", "1"));
    assert_eq!(registry.in_flight(), 1);
}

#[test]
fn finished_entries_no_longer_count_towards_rank() {
    let mut registry = MacRegistry::new();
    let (first, _) = registry.register(identity("q:1", "t1"), content("x", "y"));
    registry.register(identity("q:2", "t2"), content("x", "y"));
    registry.finish(first);
    registry.finish(first);
    let plan = take(&mut registry, "q:2", "t2").unwrap();
    assert_eq!(plan.rank, 0);
}

#[test]
fn untagged_notifications_are_tracked_but_never_taken() {
    let mut registry = MacRegistry::new();
    let (seq, replaced) = registry.register(None, content("x", "y"));
    assert!(replaced.is_none());
    registry.register(identity("q:1", "t1"), content("x", "y"));
    assert_eq!(take(&mut registry, "q:1", "t1").unwrap().rank, 1);
    registry.finish(seq);
    assert_eq!(registry.in_flight(), 0);
}

#[test]
fn capacity_drops_the_oldest_entry() {
    let mut registry = MacRegistry::new();
    registry.register(identity("first", "t"), content("x", "y"));
    for index in 0..MAC_REGISTRY_CAPACITY {
        registry.register(identity(&format!("n:{index}"), "t"), content("x", "y"));
    }
    assert_eq!(registry.in_flight(), MAC_REGISTRY_CAPACITY);
    assert!(take(&mut registry, "first", "t").is_none());
}

#[test]
fn pick_delivered_clamps_to_the_last_match() {
    assert_eq!(pick_delivered(0, 0), None);
    assert_eq!(pick_delivered(0, 1), Some(0));
    assert_eq!(pick_delivered(1, 3), Some(1));
    assert_eq!(pick_delivered(5, 2), Some(1));
}

#[test]
fn request_identity_matches_windows_fallback_to_dedupe_key() {
    let request: DesktopNotifyRequest = serde_json::from_value(serde_json::json!({
        "title": "t",
        "body": "b",
        "target": { "kind": "thread", "thread_id": "th-1" },
        "dedupeKey": "th-1:stream-done:s1",
    }))
    .unwrap();
    assert_eq!(request.kind, DesktopNotifyKind::Info);
    let identity = request_identity(&request).unwrap();
    assert_eq!(identity.tag, "th-1:stream-done:s1");
    assert_eq!(identity.group, "th-1");
    let explicit: DesktopNotifyRequest = serde_json::from_value(serde_json::json!({
        "title": "t",
        "body": "b",
        "tag": "approval:a1",
        "dedupeKey": "th-1:approval:a1",
    }))
    .unwrap();
    assert_eq!(request_identity(&explicit).unwrap().tag, "approval:a1");
}

#[test]
fn stored_target_round_trips_unchanged_into_payload() {
    let target = DesktopNotifyTarget::Thread {
        thread_id: "th-9".into(),
        segment_id: None,
    };
    let stored = stored_target(Some(&target)).unwrap();
    let payload = serde_json::to_value(StoredActivatedPayload {
        target: stored.clone(),
    })
    .unwrap();
    assert_eq!(
        payload,
        serde_json::json!({ "target": { "kind": "thread", "thread_id": "th-9" } })
    );
    assert_eq!(payload["target"], stored);
    assert!(stored_target(None).is_none());
}

#[test]
fn conversation_target_round_trips_through_registry_and_payload() {
    let target = DesktopNotifyTarget::Conversation {
        id: "colleague:s1".into(),
    };
    let stored = stored_target(Some(&target)).unwrap();
    let payload = serde_json::to_value(StoredActivatedPayload {
        target: stored.clone(),
    })
    .unwrap();
    assert_eq!(
        payload,
        serde_json::json!({ "target": { "kind": "conversation", "id": "colleague:s1" } })
    );
    let back: DesktopNotifyTarget = serde_json::from_value(stored).unwrap();
    assert!(matches!(back, DesktopNotifyTarget::Conversation { id } if id == "colleague:s1"));

    let identity = toast_identity(Some("colleague-share:n1"), Some(&target));
    let mut registry = MacRegistry::new();
    registry.register(identity.clone(), content("张三 转发了消息给你", "报价"));
    let plan = registry.take(&identity.unwrap()).unwrap();
    assert_eq!(plan.content, content("张三 转发了消息给你", "报价"));
    assert_eq!(plan.rank, 0);
}
