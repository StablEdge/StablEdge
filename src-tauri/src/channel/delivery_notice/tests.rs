use super::*;

const WINDOW: &str = "CHANNEL_REPLY_WINDOW_EXPIRED";
const QUOTA: &str = "CHANNEL_REPLY_QUOTA_EXHAUSTED";

fn target(peer_id: &str, thread_id: Option<&str>) -> DeliveryTarget {
    DeliveryTarget {
        provider: "qq".to_owned(),
        account_id: "app-1".to_owned(),
        peer_id: peer_id.to_owned(),
        thread_id: thread_id.map(str::to_owned),
    }
}

#[test]
fn a_whitelisted_failure_produces_a_notice_without_raw_identifiers() {
    let mut notices = DeliveryNotices::default();
    notices.track("d-1", target("c2c:openid-1", Some("channel-qq-abc")));
    let notice = notices.on_ack("d-1", Some(WINDOW), 0).expect("notice");
    assert_eq!(notice.provider, "qq");
    assert_eq!(notice.error_code, WINDOW);
    assert_eq!(notice.thread_id.as_deref(), Some("channel-qq-abc"));
    // peer 只给摘要：原始 openid 不出宿主。
    assert!(!notice.peer.contains("openid"));
    assert_eq!(notice.peer.len(), PEER_DIGEST_HEX_CHARS);
    let payload = serde_json::to_value(&notice).expect("json");
    assert!(payload.get("text").is_none());
}

#[test]
fn other_failures_and_successes_stay_silent() {
    let mut notices = DeliveryNotices::default();
    notices.track("d-1", target("c2c:a", None));
    notices.track("d-2", target("c2c:a", None));
    assert!(notices
        .on_ack("d-1", Some("CHANNEL_PROVIDER_QQ_UPLOAD_FAILED"), 0)
        .is_none());
    assert!(notices.on_ack("d-2", None, 0).is_none());
    // 没记过的投递（回执、typing）不提示，也不会 panic。
    assert!(notices.on_ack("unknown", Some(WINDOW), 0).is_none());
}

#[test]
fn the_same_peer_and_code_is_throttled() {
    let mut notices = DeliveryNotices::default();
    for index in 0..3 {
        notices.track(&format!("d-{index}"), target("c2c:a", None));
    }
    assert!(notices.on_ack("d-0", Some(WINDOW), 0).is_some());
    assert!(notices.on_ack("d-1", Some(WINDOW), 1_000).is_none());
    assert!(notices
        .on_ack("d-2", Some(WINDOW), NOTICE_THROTTLE_MS + 1)
        .is_some());
}

#[test]
fn a_different_code_or_peer_is_not_throttled() {
    let mut notices = DeliveryNotices::default();
    notices.track("d-1", target("c2c:a", None));
    notices.track("d-2", target("c2c:a", None));
    notices.track("d-3", target("group:b", None));
    assert!(notices.on_ack("d-1", Some(WINDOW), 0).is_some());
    assert!(notices.on_ack("d-2", Some(QUOTA), 0).is_some());
    assert!(notices.on_ack("d-3", Some(WINDOW), 0).is_some());
}

fn request(operation: ChannelOperation) -> ChannelOutboundRequest {
    ChannelOutboundRequest {
        schema_version: 1,
        delivery_id: "d-1".into(),
        request_id: "reply:e-1".into(),
        provider: crate::channel::generated_outbound::ChannelProvider::Qq,
        account_id: "app-1".into(),
        peer: serde_json::json!({"type": "dm", "id": "c2c:openid-1"}),
        operation,
        message: serde_json::json!({"type": "text", "text": "hi"}),
        attachment_refs: Vec::new(),
        reply_target: serde_json::json!({}),
    }
}

#[test]
fn only_visible_deliveries_are_tracked() {
    assert_eq!(
        DeliveryTarget::peer_worth_tracking(&request(ChannelOperation::Send)),
        Some("c2c:openid-1")
    );
    assert!(DeliveryTarget::peer_worth_tracking(&request(ChannelOperation::File)).is_some());
    assert!(DeliveryTarget::peer_worth_tracking(&request(ChannelOperation::Typing)).is_none());
    let target = DeliveryTarget::of(&request(ChannelOperation::Send), None);
    assert_eq!(target.provider, "qq");
    assert_eq!(target.peer_id, "c2c:openid-1");
}

#[test]
fn the_pending_ledger_is_bounded() {
    let mut notices = DeliveryNotices::default();
    for index in 0..(PENDING_CAPACITY + 1) {
        notices.track(&format!("d-{index}"), target("c2c:a", None));
    }
    // 最早的一条已被挤出：连接器崩溃时 ack 永远不会来，账本不能无限长。
    assert!(notices.on_ack("d-0", Some(WINDOW), 0).is_none());
    assert!(notices
        .on_ack(&format!("d-{PENDING_CAPACITY}"), Some(WINDOW), 0)
        .is_some());
}
