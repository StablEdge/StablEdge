//! 出站文本：把一段话作为一条消息发回渠道。
//!
//! 与 [`super::outbound_attachment`] 对称——出站只有这两种形态，且没有一个我们支持的渠道
//! 允许文字和文件共用一条消息。抽出来是因为发文本的调用方不止一个（一轮 agent 的最终回复、
//! `!` 命令的回执、发不出去的产物的兜底说明），而每个都要走同一串前置：过 allowlist、过
//! 幂等账本、再交给连接器。少走一步的后果不是报错而是**静默给对面刷屏**。
//!
//! # 幂等键由调用方给
//!
//! 键必须由**入站事件**派生，这样连接器重连重投同一条消息时账本能挡住第二次。但不同用途
//! 要用不同前缀（`reply:` / `cmd:`）：同一条入站消息可能既触发一条命令回执又触发别的投递，
//! 共用一个键会让后者被当成重复丢掉。
use super::config::{ChannelConfig, ConnectorProvider};
use super::generated_outbound::{ChannelOperation, ChannelOutboundRequest, ChannelProvider};
use super::peer_route::PeerRoute;
use super::ChannelService;

pub const CHANNEL_SEND_FAILED: &str = "CHANNEL_SEND_FAILED";
pub const CHANNEL_SEND_EMPTY: &str = "CHANNEL_SEND_EMPTY";
/// 对面自本次启动以来没来过消息，provider 要的会话句柄无从获得。
pub const CHANNEL_SEND_NO_SESSION: &str = "CHANNEL_SEND_NO_SESSION";
/// 连接器回了 `failed`：provider 明确拒收。
pub const CHANNEL_SEND_REJECTED: &str = "CHANNEL_SEND_REJECTED";
/// 连接器没在时限内回话；不等于没发出去，但任务不能当成功。
pub const CHANNEL_SEND_NOT_ACKED: &str = "CHANNEL_SEND_NOT_ACKED";

/// 一条纯文本不经上传，正常几秒内就有回执。
const PROACTIVE_ACK_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

/// 这段文字是谁说的，写进消息的 `source`。
///
/// IM 里的人看措辞就分得清，webhook 对面是程序：所有消息都是一样的 POST，不标出来它就分不清
/// 哪条是 agent 的回答、哪条是宿主的通知（命令回执、文件汇总），后者也不该被当成对话内容。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Speaker {
    Agent,
    System,
}

pub(super) fn text_message(text: &str, speaker: Speaker) -> serde_json::Value {
    let source = match speaker {
        Speaker::Agent => "agent",
        Speaker::System => "system",
    };
    serde_json::json!({"type": "text", "text": text, "source": source})
}

/// 发一条文本消息。成功与否只回布尔：调用方拿它做不了别的，失败已经在这里记了日志。
pub(super) async fn deliver(
    channel: &ChannelService,
    config: &ChannelConfig,
    route: &PeerRoute,
    request_id: &str,
    text: &str,
    speaker: Speaker,
) -> bool {
    let request = ChannelOutboundRequest {
        schema_version: 1,
        delivery_id: uuid::Uuid::new_v4().to_string(),
        request_id: request_id.to_owned(),
        provider: route.provider,
        account_id: route.account_id.clone(),
        peer: route.peer.clone(),
        operation: ChannelOperation::Send,
        message: text_message(text, speaker),
        attachment_refs: Vec::new(),
        reply_target: route.reply_target.clone(),
    };
    if let Err(code) = channel.reserve_outbound(config, &request).await {
        tracing::warn!(code, "channel outbound rejected before delivery");
        return false;
    }
    let Ok(encoded) = serde_json::to_value(&request) else {
        return false;
    };
    if let Err(code) = channel.lifecycle.deliver(&encoded).await {
        tracing::warn!(code, "channel delivery could not reach the connector");
        return false;
    }
    true
}

/// 任务图主动投递：不绑入站事件，幂等键用 `task:` 前缀，避免和回复/命令回执撞车。
///
/// 只发到配置里已放行的会话；名单外的 peer 在 `reserve_outbound` 被拒。
///
/// 与回复链路不同，这里要等连接器的 ack：节点的成功会被当成"对面收到了"，只写进 stdin
/// 就返回的话，provider 拒收（微信缺会话句柄回 `ret=-2`）在任务里照样是绿的。
///
/// 调用方：图形版命令 `channel_send_text`、专注转发，以及宿主任务引擎的 remote 节点。
pub(crate) async fn deliver_proactive(
    channel: &ChannelService,
    config: &ChannelConfig,
    provider: ConnectorProvider,
    account_id: &str,
    peer_id: &str,
    text: &str,
) -> Result<(), SendFailure> {
    if text.trim().is_empty() {
        return Err(CHANNEL_SEND_EMPTY.into());
    }
    let provider = provider.into();
    let recent = channel
        .latest_peer_route(provider, account_id, peer_id)
        .await;
    // 微信只认入站带来的 `context_token`，没有它服务端直接拒收，发了也白发。
    if recent.is_none() && provider == ChannelProvider::Wechat {
        return Err(CHANNEL_SEND_NO_SESSION.into());
    }
    let (peer, reply_target) = recent.map_or_else(
        || (serde_json::json!({"id": peer_id}), serde_json::json!({})),
        |route| (route.peer, route.reply_target),
    );
    let request = ChannelOutboundRequest {
        schema_version: 1,
        delivery_id: uuid::Uuid::new_v4().to_string(),
        request_id: format!("task:{}", uuid::Uuid::new_v4()),
        provider,
        account_id: account_id.to_owned(),
        peer,
        operation: ChannelOperation::Send,
        message: text_message(text, Speaker::System),
        attachment_refs: Vec::new(),
        reply_target,
    };
    deliver_acked(channel, config, &request).await
}

/// 过放行名单与幂等账本、交给连接器，并等它的 ack：provider 拒收要能报回调用方。
pub(super) async fn deliver_acked(
    channel: &ChannelService,
    config: &ChannelConfig,
    request: &ChannelOutboundRequest,
) -> Result<(), SendFailure> {
    channel.reserve_outbound(config, request).await?;
    let Ok(encoded) = serde_json::to_value(request) else {
        return Err(CHANNEL_SEND_FAILED.into());
    };
    let ack = channel.watch_delivery(&request.delivery_id).await;
    if channel.lifecycle.deliver(&encoded).await.is_err() {
        channel.forget_delivery(&request.delivery_id).await;
        return Err(CHANNEL_SEND_FAILED.into());
    }
    match tokio::time::timeout(PROACTIVE_ACK_TIMEOUT, ack).await {
        Ok(Ok(outcome)) if outcome.delivered => Ok(()),
        Ok(Ok(outcome)) => {
            tracing::warn!(
                delivery_id = %request.delivery_id,
                error_code = outcome.error_code.as_deref().unwrap_or(""),
                "task channel delivery rejected by provider"
            );
            Err(SendFailure {
                code: CHANNEL_SEND_REJECTED,
                provider_code: outcome.error_code,
            })
        }
        _ => {
            channel.forget_delivery(&request.delivery_id).await;
            Err(CHANNEL_SEND_NOT_ACKED.into())
        }
    }
}

/// 主动投递失败：宿主侧的分类码，加上 provider 拒收时它自己给的码。
///
/// 后者要一路带到任务界面：同一个"被拒"背后可能是机器人不在群里，也可能是缺发消息权限，
/// 两者的修法完全不同，只给分类码的话用户只能去翻宿主日志。
#[derive(Debug, PartialEq, Eq)]
pub struct SendFailure {
    pub code: &'static str,
    pub provider_code: Option<String>,
}

impl From<&'static str> for SendFailure {
    fn from(code: &'static str) -> Self {
        Self {
            code,
            provider_code: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::channel::config::ConnectorAccountConfig;
    use crate::state::{AccountScope, AccountScopeSnapshot};
    use std::sync::Arc;

    fn service(root: &std::path::Path) -> ChannelService {
        let scope = Arc::new(AccountScope::new(AccountScopeSnapshot {
            user_root: root.to_path_buf(),
            ..Default::default()
        }));
        ChannelService::new(root.to_path_buf(), scope, true)
    }

    fn config(provider: ConnectorProvider) -> ChannelConfig {
        ChannelConfig {
            enabled: true,
            accounts: vec![ConnectorAccountConfig {
                provider,
                account_id: "bot".into(),
                enabled: true,
                permission: Default::default(),
                allow_send_files: false,
                peer_approval: Default::default(),
                outbound_peer_allowlist: vec!["peer".into()],
                model_key: None,
                proxy_url: None,
            }],
        }
    }

    #[tokio::test]
    async fn wechat_without_an_inbound_session_fails_before_sending() {
        let dir = tempfile::tempdir().expect("tempdir");
        let channel = service(dir.path());
        let result = deliver_proactive(
            &channel,
            &config(ConnectorProvider::Wechat),
            ConnectorProvider::Wechat,
            "bot",
            "peer",
            "hi",
        )
        .await;
        assert_eq!(result, Err(CHANNEL_SEND_NO_SESSION.into()));
    }

    #[tokio::test]
    async fn a_stopped_connector_is_a_failure_not_a_silent_success() {
        let dir = tempfile::tempdir().expect("tempdir");
        let channel = service(dir.path());
        let result = deliver_proactive(
            &channel,
            &config(ConnectorProvider::Webhook),
            ConnectorProvider::Webhook,
            "bot",
            "peer",
            "hi",
        )
        .await;
        assert_eq!(result, Err(CHANNEL_SEND_FAILED.into()));
    }
}
