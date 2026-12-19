use super::held::{admit_held, release_held};
use super::*;
use std::collections::VecDeque;

#[test]
fn request_fields_default_for_old_callers() {
    let request: DesktopNotifyRequest =
        serde_json::from_value(serde_json::json!({ "title": "t", "body": "b" })).unwrap();
    assert!(request.dedupe_key.is_none());
    assert!(!request.background_only);
    assert_eq!(request.kind, DesktopNotifyKind::Info);
    assert!(request.tag.is_none());
    assert!(request.view_label.is_none());
    let request: DesktopNotifyRequest = serde_json::from_value(serde_json::json!({
        "title": "t",
        "body": "b",
        "target": { "kind": "thread", "thread_id": "th-1" },
        "dedupeKey": "stream-done:s1",
        "backgroundOnly": true,
    }))
    .unwrap();
    assert_eq!(request.dedupe_key.as_deref(), Some("stream-done:s1"));
    assert!(request.background_only);
    let request: DesktopNotifyRequest = serde_json::from_value(serde_json::json!({
        "title": "t",
        "body": "b",
        "kind": "action_required",
        "tag": "approval:a1",
        "viewLabel": "查看",
        "dismissLabel": "关闭",
    }))
    .unwrap();
    assert_eq!(request.kind, DesktopNotifyKind::ActionRequired);
    assert_eq!(request.tag.as_deref(), Some("approval:a1"));
    assert_eq!(request.view_label.as_deref(), Some("查看"));
    assert_eq!(request.dismiss_label.as_deref(), Some("关闭"));
}

#[test]
fn retract_request_parses_tag_and_target() {
    let request: DesktopNotifyRetractRequest = serde_json::from_value(serde_json::json!({
        "tag": "question:q1",
        "target": { "kind": "thread", "thread_id": "th-1" },
    }))
    .unwrap();
    let identity = toast::toast_identity(Some(&request.tag), request.target.as_ref()).unwrap();
    assert_eq!(identity.tag, "question:q1");
    assert_eq!(identity.group, "th-1");
    let empty: DesktopNotifyRetractRequest =
        serde_json::from_value(serde_json::json!({ "tag": "  " })).unwrap();
    assert!(toast::toast_identity(Some(&empty.tag), empty.target.as_ref()).is_none());
}

#[test]
fn thread_target_segment_anchor_is_optional_both_ways() {
    let old: DesktopNotifyTarget =
        serde_json::from_value(serde_json::json!({ "kind": "thread", "thread_id": "th-1" }))
            .unwrap();
    let DesktopNotifyTarget::Thread { segment_id, .. } = &old else {
        panic!("expected thread target");
    };
    assert!(segment_id.is_none());
    // 点击事件回传给前端：没有锚点时不带该字段，旧前端照常解析。
    assert_eq!(
        serde_json::to_value(&old).unwrap(),
        serde_json::json!({ "kind": "thread", "thread_id": "th-1" })
    );
    let anchored: DesktopNotifyTarget = serde_json::from_value(serde_json::json!({
        "kind": "thread",
        "thread_id": "th-1",
        "segment_id": "plan:p1",
    }))
    .unwrap();
    let DesktopNotifyTarget::Thread { segment_id, .. } = &anchored else {
        panic!("expected thread target");
    };
    assert_eq!(segment_id.as_deref(), Some("plan:p1"));
    assert_eq!(
        serde_json::to_value(&anchored).unwrap()["segment_id"],
        serde_json::json!("plan:p1")
    );
}

const CONVERSATION_ID: &str = "colleague:share-1";

fn conversation() -> DesktopNotifyTarget {
    DesktopNotifyTarget::Conversation {
        id: CONVERSATION_ID.into(),
    }
}

#[test]
fn conversation_target_round_trips_and_activation_payload_shape() {
    let parsed: DesktopNotifyTarget = serde_json::from_value(serde_json::json!({
        "kind": "conversation",
        "id": CONVERSATION_ID,
    }))
    .unwrap();
    assert!(matches!(&parsed, DesktopNotifyTarget::Conversation { id } if id == CONVERSATION_ID));
    let payload = serde_json::to_value(ActivatedPayload { target: parsed }).unwrap();
    assert_eq!(
        payload,
        serde_json::json!({ "target": { "kind": "conversation", "id": CONVERSATION_ID } })
    );
    let request: DesktopNotifyRequest = serde_json::from_value(serde_json::json!({
        "title": "t",
        "body": "b",
        "target": { "kind": "conversation", "id": CONVERSATION_ID },
    }))
    .unwrap();
    assert!(matches!(
        request.target,
        Some(DesktopNotifyTarget::Conversation { .. })
    ));
}

#[test]
fn share_kind_is_still_rejected() {
    let share = serde_json::from_value::<DesktopNotifyTarget>(serde_json::json!({
        "kind": "share",
        "share_uuid": "s1",
    }));
    assert!(share.is_err());
    let request = serde_json::from_value::<DesktopNotifyRequest>(serde_json::json!({
        "title": "t",
        "body": "b",
        "target": { "kind": "share", "share_uuid": "s1" },
    }));
    assert!(request.is_err());
}

#[test]
fn target_thread_ignores_conversation_targets() {
    assert_eq!(target_thread(Some(&conversation())), None);
    let thread = DesktopNotifyTarget::Thread {
        thread_id: "th-1".into(),
        segment_id: None,
    };
    assert_eq!(target_thread(Some(&thread)), Some("th-1"));
    assert_eq!(target_thread(None), None);
}

#[tokio::test]
async fn resolve_owner_returns_origin_for_conversation_without_lookup() {
    let calls = std::cell::Cell::new(0);
    let owner = resolve_owner_with("main", Some(&conversation()), |_| {
        calls.set(calls.get() + 1);
        async { Some(Some("ws-1".to_owned())) }
    })
    .await;
    assert_eq!(owner, "main");
    assert_eq!(calls.get(), 0);
}

#[tokio::test]
async fn resolve_owner_still_looks_up_thread_targets() {
    let thread = DesktopNotifyTarget::Thread {
        thread_id: "th-lookup".into(),
        segment_id: None,
    };
    let seen = std::cell::RefCell::new(Vec::new());
    // 查不到项目时回退发起窗口，与拆分前一致。
    let owner = resolve_owner_with("origin-w", Some(&thread), |thread_id| {
        seen.borrow_mut().push(thread_id);
        async { None }
    })
    .await;
    assert_eq!(owner, "origin-w");
    assert_eq!(seen.borrow().as_slice(), ["th-lookup".to_owned()]);
    let owner = resolve_owner_with("origin-w", None, |_| async { Some(None) }).await;
    assert_eq!(owner, "origin-w");
}

#[test]
fn held_notifications_make_room_by_closing_the_oldest() {
    let mut held = VecDeque::new();
    for id in 1..=3 {
        assert_eq!(admit_held(&mut held, id, 3), None);
    }
    // 满了：最早的一条让位，交给调用方关掉；列表里留最新的三条。
    assert_eq!(admit_held(&mut held, 4, 3), Some(1));
    assert_eq!(held, VecDeque::from([2, 3, 4]));
    // 被点掉或关掉的放掉记录，腾出位置后不再让位。
    release_held(&mut held, 3);
    assert_eq!(admit_held(&mut held, 5, 3), None);
    assert_eq!(held, VecDeque::from([2, 4, 5]));
    // 让过位的那条线程放手时再放一次，也不碰别的记录。
    release_held(&mut held, 1);
    assert_eq!(held.len(), 3);
}

#[tokio::test]
async fn resolve_owner_prefers_the_window_that_has_the_thread_open() {
    // 登记表是进程级静态量：用独有的 label 与对话 id，结束时清掉。
    let holder = "workspace-test-notify-holder";
    window_threads::sync(holder, vec!["th-notify-open".to_owned()]);
    let thread = DesktopNotifyTarget::Thread {
        thread_id: "th-notify-open".into(),
        segment_id: None,
    };
    let calls = std::cell::Cell::new(0);
    let owner = resolve_owner_with("origin-w", Some(&thread), |_| {
        calls.set(calls.get() + 1);
        async { Some(Some("ws-1".to_owned())) }
    })
    .await;
    assert_eq!(owner, holder);
    assert_eq!(
        calls.get(),
        0,
        "no project lookup when a window has it open"
    );
    assert!(window_threads::forget(holder));
}

#[test]
fn outcome_names_are_the_front_end_contract() {
    for (outcome, name) in [
        (DesktopNotifyOutcome::Shown, "shown"),
        (DesktopNotifyOutcome::ShownQuiet, "shown_quiet"),
        (DesktopNotifyOutcome::Watching, "watching"),
        (DesktopNotifyOutcome::Foreground, "foreground"),
        (DesktopNotifyOutcome::Duplicate, "duplicate"),
        (DesktopNotifyOutcome::Dropped, "dropped"),
    ] {
        assert_eq!(serde_json::to_value(outcome).unwrap(), name);
    }
}

#[test]
fn outcome_tells_watching_from_foreground_and_quiet_from_shown() {
    assert_eq!(gate::in_front(true), DesktopNotifyOutcome::Watching);
    assert_eq!(gate::in_front(false), DesktopNotifyOutcome::Foreground);
    let mut gated = crate::notify::request::NotifyRequest::default();
    assert_eq!(gate::shown(&gated), DesktopNotifyOutcome::Shown);
    gated.quiet = true;
    assert_eq!(gate::shown(&gated), DesktopNotifyOutcome::ShownQuiet);
}
