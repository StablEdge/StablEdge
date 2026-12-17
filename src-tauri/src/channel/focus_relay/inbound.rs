//! 入站消息转给专注对话（经宿主上下文发事件）。两种宿主都起渠道帧循环（见 `host::startup`）。
use super::super::config::ConnectorProvider;
use super::super::generated_inbound::ChannelInboundEvent;
use super::super::inbound_message::InboundMessage;
use super::super::peer_route::PeerRoute;
use super::{
    peer_key, relay, FocusRemoteInboundPayload, FocusRemoteSender, Relay, MAX_ID_CHARS,
    MAX_NAME_CHARS, MAX_TEXT_CHARS,
};
use crate::ipc::constants::events;
use crate::state::AppState;

fn clipped(value: Option<&str>, max: usize) -> Option<String> {
    value
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(|v| v.chars().take(max).collect())
}

/// 入站已过放行与去重后调用。返回 `true` 表示这条消息归专注模式（转走或忽略），普通远程
/// 对话不再处理它。
pub(in crate::channel) async fn intercept(
    state: &AppState,
    event: &ChannelInboundEvent,
    message: &InboundMessage,
) -> bool {
    let provider = ConnectorProvider::from(event.provider);
    let peer_id = event
        .peer
        .get("id")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default();
    let sender = FocusRemoteSender {
        id: clipped(
            event.sender.get("id").and_then(serde_json::Value::as_str),
            MAX_ID_CHARS,
        )
        .unwrap_or_default(),
        name: clipped(
            event.sender.get("name").and_then(serde_json::Value::as_str),
            MAX_NAME_CHARS,
        ),
        last_at_ms: chrono::Utc::now().timestamp_millis(),
    };
    let (sender_id, sender_name) = (sender.id.clone(), sender.name.clone());
    let decision = relay().route(peer_key(provider, &event.account_id, peer_id), sender);
    let thread_key = match decision {
        Relay::NotBound => return false,
        Relay::Ignore => {
            tracing::debug!("focus remote: message from a sender outside the allowlist ignored");
            state
                .channel
                .discard_attachments(&message.attachment_ids)
                .await;
            return true;
        }
        Relay::Forward(thread_key) => thread_key,
    };
    state
        .channel
        .discard_attachments(&message.attachment_ids)
        .await;
    // 回发走主动投递，它取这个会话最近一次的路由；不记的话钉钉拿不到新的会话句柄。
    let route = PeerRoute {
        provider: provider.into(),
        account_id: event.account_id.clone(),
        peer: event.peer.clone(),
        reply_target: event.reply_target.clone(),
    };
    state
        .channel
        .remember_route(&format!("focus:{thread_key}"), route)
        .await;
    let payload = FocusRemoteInboundPayload {
        thread_key,
        sender_id,
        sender_name,
        text: message.text.chars().take(MAX_TEXT_CHARS).collect(),
        attachments: u32::try_from(message.attachment_ids.len()).unwrap_or(u32::MAX),
    };
    if let Err(error) = crate::host::emit(events::FOCUS_REMOTE_INBOUND, payload) {
        tracing::warn!(%error, "focus remote inbound could not reach the window");
    }
    true
}
