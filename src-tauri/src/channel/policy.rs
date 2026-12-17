use super::config::{ChannelConfig, ConnectorProvider};
use super::generated_inbound::ChannelInboundEvent;
use super::generated_outbound::ChannelOutboundRequest;

pub const CHANNEL_DISABLED: &str = "CHANNEL_DISABLED";
pub const CHANNEL_ACCOUNT_DISABLED: &str = "CHANNEL_ACCOUNT_DISABLED";
pub const CHANNEL_OUTBOUND_DENIED: &str = "CHANNEL_OUTBOUND_DENIED";
pub const CHANNEL_INBOUND_DENIED: &str = "CHANNEL_INBOUND_DENIED";
pub const CHANNEL_MESSAGE_TOO_LARGE: &str = "CHANNEL_MESSAGE_TOO_LARGE";
const MAX_OUTBOUND_MESSAGE_BYTES: usize = 64 * 1024;

/// 入站放行判定：同一份 allowlist 双向生效。
///
/// 这里是**唯一**的入站裁决点。Connector 不留 allowlist 副本：它是这对进程里不可信的
/// 一半，它的意见从来不是安全边界；而且副本会坏掉接入本身——用户在聊天客户端里读不到
/// 自己的 chat id，宿主必须能看到那条尚未授权的第一条消息，才能给出"允许这个会话"。
pub fn authorize_inbound(
    config: &ChannelConfig,
    event: &ChannelInboundEvent,
) -> Result<(), &'static str> {
    if !config.enabled {
        return Err(CHANNEL_DISABLED);
    }
    let provider = ConnectorProvider::from(event.provider);
    let account = config
        .accounts
        .iter()
        .find(|item| item.provider == provider && item.account_id == event.account_id)
        .filter(|item| item.enabled)
        .ok_or(CHANNEL_ACCOUNT_DISABLED)?;
    let peer_id = event
        .peer
        .get("id")
        .and_then(serde_json::Value::as_str)
        .ok_or(CHANNEL_INBOUND_DENIED)?;
    if !account.allows_peer(peer_id) {
        return Err(CHANNEL_INBOUND_DENIED);
    }
    Ok(())
}

pub fn authorize_outbound(
    config: &ChannelConfig,
    request: &ChannelOutboundRequest,
) -> Result<(), &'static str> {
    request.validate().map_err(|_| CHANNEL_OUTBOUND_DENIED)?;
    if !config.enabled {
        return Err(CHANNEL_DISABLED);
    }
    let provider = ConnectorProvider::from(request.provider);
    let account = config
        .accounts
        .iter()
        .find(|item| item.provider == provider && item.account_id == request.account_id)
        .filter(|item| item.enabled)
        .ok_or(CHANNEL_ACCOUNT_DISABLED)?;
    let peer_id = request
        .peer
        .get("id")
        .and_then(serde_json::Value::as_str)
        .ok_or(CHANNEL_OUTBOUND_DENIED)?;
    if !account.allows_peer(peer_id) {
        return Err(CHANNEL_OUTBOUND_DENIED);
    }
    let message_bytes = serde_json::to_vec(&request.message)
        .map_err(|_| CHANNEL_OUTBOUND_DENIED)?
        .len();
    if message_bytes > MAX_OUTBOUND_MESSAGE_BYTES {
        return Err(CHANNEL_MESSAGE_TOO_LARGE);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::generated_outbound::{ChannelOperation, ChannelProvider};
    use super::*;

    fn request(peer: &str) -> ChannelOutboundRequest {
        ChannelOutboundRequest {
            schema_version: 1,
            delivery_id: "delivery-1".into(),
            request_id: "request-1".into(),
            provider: ChannelProvider::Telegram,
            account_id: "bot".into(),
            peer: serde_json::json!({"type": "dm", "id": peer}),
            operation: ChannelOperation::Send,
            message: serde_json::json!({"text": "hello"}),
            attachment_refs: Vec::new(),
            reply_target: serde_json::json!({}),
        }
    }

    #[test]
    fn outbound_requires_enabled_allowlisted_account_and_peer() {
        let config = ChannelConfig {
            enabled: true,
            accounts: vec![super::super::config::ConnectorAccountConfig {
                provider: ConnectorProvider::Telegram,
                account_id: "bot".into(),
                enabled: true,
                permission: Default::default(),
                allow_send_files: false,
                peer_approval: Default::default(),
                outbound_peer_allowlist: vec!["peer-ok".into()],
                model_key: None,
                proxy_url: None,
            }],
        };
        assert_eq!(
            authorize_outbound(&config, &request("peer-no")),
            Err(CHANNEL_OUTBOUND_DENIED)
        );
        assert_eq!(authorize_outbound(&config, &request("peer-ok")), Ok(()));
    }

    #[test]
    fn inbound_uses_the_same_allowlist_as_outbound() {
        let config = ChannelConfig {
            enabled: true,
            accounts: vec![super::super::config::ConnectorAccountConfig {
                provider: ConnectorProvider::Telegram,
                account_id: "bot".into(),
                enabled: true,
                permission: Default::default(),
                allow_send_files: false,
                peer_approval: Default::default(),
                outbound_peer_allowlist: vec!["peer-ok".into()],
                model_key: None,
                proxy_url: None,
            }],
        };
        assert_eq!(
            authorize_inbound(&config, &inbound("peer-no")),
            Err(CHANNEL_INBOUND_DENIED)
        );
        assert_eq!(authorize_inbound(&config, &inbound("peer-ok")), Ok(()));
        let disabled = ChannelConfig {
            enabled: false,
            ..config
        };
        assert_eq!(
            authorize_inbound(&disabled, &inbound("peer-ok")),
            Err(CHANNEL_DISABLED)
        );
    }

    fn inbound(peer: &str) -> ChannelInboundEvent {
        ChannelInboundEvent {
            schema_version: 1,
            event_id: "event-1".into(),
            provider: super::super::generated_inbound::ChannelProvider::Telegram,
            account_id: "bot".into(),
            peer: serde_json::json!({"type": "dm", "id": peer}),
            sender: serde_json::json!({"id": "sender"}),
            message: serde_json::json!({"type": "text", "text": "hi"}),
            reply_target: serde_json::json!({}),
            received_at: 1,
        }
    }
}
