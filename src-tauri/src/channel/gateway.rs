use super::generated_inbound::ChannelInboundEvent;
use sha2::{Digest, Sha256};
use std::collections::{HashSet, VecDeque};

pub const CHANNEL_EVENT_TOO_LARGE: &str = "CHANNEL_EVENT_TOO_LARGE";
pub const CHANNEL_EVENT_DUPLICATE: &str = "CHANNEL_EVENT_DUPLICATE";
pub const CHANNEL_IDENTITY_INVALID: &str = "CHANNEL_IDENTITY_INVALID";
const MAX_INBOUND_EVENT_BYTES: usize = 256 * 1024;
const DEDUP_CAPACITY: usize = 4096;
/// 入站 `peer` 里可选的会话串字段；存在时对话身份按「频道 + thread」派生。
pub const PEER_THREAD_FIELD: &str = "thread";
/// 混进 thread 身份的固定标签，保证它与按发送者派生的身份不可能撞上。
const THREAD_SUBJECT_TAG: &str = "thread";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MappedIdentity {
    pub opaque_subject: String,
}

#[derive(Default)]
pub struct InboundGateway {
    seen: HashSet<String>,
    order: VecDeque<String>,
}

impl InboundGateway {
    pub fn admit(&mut self, event: &ChannelInboundEvent) -> Result<MappedIdentity, &'static str> {
        event.validate().map_err(|_| CHANNEL_IDENTITY_INVALID)?;
        let bytes = serde_json::to_vec(event)
            .map_err(|_| CHANNEL_IDENTITY_INVALID)?
            .len();
        if bytes > MAX_INBOUND_EVENT_BYTES {
            return Err(CHANNEL_EVENT_TOO_LARGE);
        }
        if self.seen.contains(&event.event_id) {
            return Err(CHANNEL_EVENT_DUPLICATE);
        }
        let sender_id = event
            .sender
            .get("id")
            .and_then(serde_json::Value::as_str)
            .filter(|value| !value.trim().is_empty())
            .ok_or(CHANNEL_IDENTITY_INVALID)?;
        let identity = map_identity(&identity_subject(event, sender_id));
        self.seen.insert(event.event_id.clone());
        self.order.push_back(event.event_id.clone());
        if self.order.len() > DEDUP_CAPACITY {
            if let Some(expired) = self.order.pop_front() {
                self.seen.remove(&expired);
            }
        }
        Ok(identity)
    }
}

/// 身份来源：会话带 `peer.thread`（频道里的一串回复）时按「频道 + thread」派生，否则按发送者。
///
/// 频道里多人各自 @ 机器人开的是各自的 thread，应当各是一条对话；同一个 thread 里换了个人接话
/// 仍是同一条。按发送者派生会把一个人在不同 thread 里的事混进一条对话。私聊顶层消息不带
/// `thread`，仍是一人一条。准入不受影响：名单始终按 `peer.id` 认。
fn identity_subject(event: &ChannelInboundEvent, sender_id: &str) -> String {
    let thread = event
        .peer
        .get(PEER_THREAD_FIELD)
        .and_then(serde_json::Value::as_str)
        .filter(|value| !value.trim().is_empty());
    let peer_id = event.peer.get("id").and_then(serde_json::Value::as_str);
    match (thread, peer_id) {
        (Some(thread), Some(peer_id)) => format!(
            "{:?}\0{}\0{}\0{}\0{}",
            event.provider, event.account_id, peer_id, THREAD_SUBJECT_TAG, thread
        ),
        _ => format!("{:?}\0{}\0{}", event.provider, event.account_id, sender_id),
    }
}

fn map_identity(provider_subject: &str) -> MappedIdentity {
    let digest = Sha256::digest(provider_subject.as_bytes());
    MappedIdentity {
        opaque_subject: format!("channel:{digest:x}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::channel::generated_inbound::{ChannelInboundEvent, ChannelProvider};

    fn event() -> ChannelInboundEvent {
        ChannelInboundEvent {
            schema_version: 1,
            event_id: "event-1".into(),
            provider: ChannelProvider::Webhook,
            account_id: "account".into(),
            peer: serde_json::json!({"type": "dm", "id": "peer"}),
            sender: serde_json::json!({"id": "external-user", "display_name": "not-an-identity"}),
            message: serde_json::json!({"type": "text", "text": "hello"}),
            reply_target: serde_json::json!({}),
            received_at: 1,
        }
    }

    #[test]
    fn deduplicates_and_maps_external_identity_to_opaque_subject() {
        let mut gateway = InboundGateway::default();
        let identity = gateway.admit(&event()).expect("first event admitted");
        assert!(identity.opaque_subject.starts_with("channel:"));
        assert!(!identity.opaque_subject.contains("external-user"));
        assert_eq!(gateway.admit(&event()), Err(CHANNEL_EVENT_DUPLICATE));
    }

    fn threaded(event_id: &str, sender: &str, thread: &str) -> ChannelInboundEvent {
        ChannelInboundEvent {
            event_id: event_id.into(),
            peer: serde_json::json!({"type": "channel", "id": "C1", "thread": thread}),
            sender: serde_json::json!({"id": sender}),
            ..event()
        }
    }

    #[test]
    fn a_thread_is_one_conversation_whoever_speaks_in_it() {
        let mut gateway = InboundGateway::default();
        let alice = gateway.admit(&threaded("e1", "U-alice", "171.1")).unwrap();
        let bob = gateway.admit(&threaded("e2", "U-bob", "171.1")).unwrap();
        assert_eq!(alice, bob);
        let other = gateway.admit(&threaded("e3", "U-alice", "172.9")).unwrap();
        assert_ne!(alice, other, "同一个人的不同 thread 是不同对话");
    }

    #[test]
    fn without_a_thread_identity_still_follows_the_sender() {
        let mut gateway = InboundGateway::default();
        let dm = gateway.admit(&event()).unwrap();
        let blank = gateway
            .admit(&threaded("e9", "external-user", " "))
            .unwrap();
        // 空 thread 按缺省处理：私聊顶层消息一人一条。
        assert_eq!(dm, blank);
    }
}
