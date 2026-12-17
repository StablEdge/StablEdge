//! 议题收件（41-3）经渠道回复来源：挂在原消息下回一句，带稳定的去重键。
//!
//! 与远端对话的回复走同一道前置（放行名单 + 幂等账本 + 等 ack），区别只在两个 x-field：
//! `reply_in_thread` 让连接器调「回复消息」而不是往会话里另发一条；`dedupe_key` 由 issues 按
//! 触发与副作用种类算出（见 `issues::intake::dedupe_key`），连接器截断后作为飞书的 uuid。
//! 键必须稳定：长连接是集群模式，同一条消息可能在两台设备上各被认领一次。
use super::config::ConnectorProvider;
use super::generated_outbound::{ChannelOperation, ChannelOutboundRequest};
use super::outbound_text::{
    deliver_acked, text_message, SendFailure, Speaker, CHANNEL_SEND_FAILED, CHANNEL_SEND_REJECTED,
};
use super::policy::{CHANNEL_ACCOUNT_DISABLED, CHANNEL_DISABLED, CHANNEL_OUTBOUND_DENIED};
use crate::state::AppState;

/// 幂等账本里的请求前缀：与回复（`reply:`）、命令（`cmd:`）、任务（`task:`）分开。
const REQUEST_PREFIX: &str = "intake:";
/// 飞书业务码 230002（机器人不在群里），经连接器的 `CHANNEL_PROVIDER_LARK_ERROR_<code>` 带回。
const LARK_BOT_NOT_IN_CHAT: &str = "CHANNEL_PROVIDER_LARK_ERROR_230002";

/// 发不出去的原因，按调用方要不要计失败次数分好类：issues 不必认识 channel 的错误码。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReplyFailure {
    /// 远端控制整体关闭，或这个账号不存在 / 被停用。
    AccountUnavailable,
    /// 连接器没在运行，消息没写进去。
    NotConnected,
    /// 会话不在放行名单里（没放行或已撤销）。
    PeerNotAllowed,
    /// 飞书回 230002：机器人不在这个群里。
    BotNotInChat,
    /// 其余：宿主分类码与 provider 自己的码（限流、超时、缺权限等）。
    Other {
        code: &'static str,
        provider_code: Option<String>,
    },
}

impl From<SendFailure> for ReplyFailure {
    fn from(failure: SendFailure) -> Self {
        let bot_missing = failure.code == CHANNEL_SEND_REJECTED
            && failure.provider_code.as_deref() == Some(LARK_BOT_NOT_IN_CHAT);
        match failure.code {
            _ if bot_missing => Self::BotNotInChat,
            CHANNEL_DISABLED | CHANNEL_ACCOUNT_DISABLED => Self::AccountUnavailable,
            CHANNEL_SEND_FAILED => Self::NotConnected,
            CHANNEL_OUTBOUND_DENIED => Self::PeerNotAllowed,
            code => Self::Other {
                code,
                provider_code: failure.provider_code,
            },
        }
    }
}

/// 一条回复：发给哪个账号的哪个会话、挂在哪条消息下、说什么、用哪个去重键。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IntakeReply<'a> {
    pub provider: ConnectorProvider,
    pub account_id: &'a str,
    pub peer_id: &'a str,
    pub message_id: &'a str,
    pub text: &'a str,
    pub dedupe_key: &'a str,
}

/// 构造出站请求。请求 id 每次新取：失败后由回复队列重试时不能被账本当成重复挡掉；
/// 跨重试、跨设备的去重交给 `dedupe_key`。
pub(super) fn request(reply: &IntakeReply<'_>, peer: serde_json::Value) -> ChannelOutboundRequest {
    let mut request = ChannelOutboundRequest {
        schema_version: 1,
        delivery_id: uuid::Uuid::new_v4().to_string(),
        request_id: format!("{REQUEST_PREFIX}{}", uuid::Uuid::new_v4()),
        provider: reply.provider.into(),
        account_id: reply.account_id.to_owned(),
        peer,
        operation: ChannelOperation::Send,
        message: text_message(reply.text, Speaker::System),
        attachment_refs: Vec::new(),
        reply_target: serde_json::json!({}),
    };
    request.set_message_dedupe_key(reply.dedupe_key);
    request.set_message_reply_in_thread(true);
    request.set_reply_target_message_id(reply.message_id);
    request
}

/// 发出并等连接器 ack。会话不在放行名单里（含撤销放行）时在账本前就被拒，不发。
pub async fn send(state: &AppState, reply: &IntakeReply<'_>) -> Result<(), ReplyFailure> {
    let config = state.user_config.read().await.channel_config.clone();
    let recent = state
        .channel
        .latest_peer_route(reply.provider.into(), reply.account_id, reply.peer_id)
        .await;
    let peer = recent.map_or_else(|| serde_json::json!({"id": reply.peer_id}), |r| r.peer);
    deliver_acked(&state.channel, &config, &request(reply, peer))
        .await
        .map_err(ReplyFailure::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply() -> IntakeReply<'static> {
        IntakeReply {
            provider: ConnectorProvider::Lark,
            account_id: "cli_app",
            peer_id: "oc_team",
            message_id: "om_1",
            text: "已收到",
            dedupe_key: "k".repeat(50).leak(),
        }
    }

    #[test]
    fn the_request_replies_under_the_original_message_with_a_stable_key() {
        let built = request(
            &reply(),
            serde_json::json!({"type": "group", "id": "oc_team"}),
        );
        assert_eq!(built.message_dedupe_key(), Some("k".repeat(50).as_str()));
        assert_eq!(built.message_reply_in_thread(), Some(true));
        assert_eq!(built.reply_target_message_id(), Some("om_1"));
        assert!(built.request_id.starts_with(REQUEST_PREFIX));
        assert!(built.validate().is_ok());
    }

    #[test]
    fn every_attempt_gets_fresh_ids_but_the_same_dedupe_key() {
        let peer = serde_json::json!({"id": "oc_team"});
        let first = request(&reply(), peer.clone());
        let second = request(&reply(), peer);
        assert_ne!(first.request_id, second.request_id);
        assert_ne!(first.delivery_id, second.delivery_id);
        assert_eq!(first.message_dedupe_key(), second.message_dedupe_key());
    }

    #[test]
    fn send_failures_are_classified_for_the_reply_queue() {
        let rejected = |provider: &str| SendFailure {
            code: CHANNEL_SEND_REJECTED,
            provider_code: Some(provider.to_owned()),
        };
        assert_eq!(
            ReplyFailure::from(SendFailure::from(CHANNEL_DISABLED)),
            ReplyFailure::AccountUnavailable
        );
        assert_eq!(
            ReplyFailure::from(SendFailure::from(CHANNEL_ACCOUNT_DISABLED)),
            ReplyFailure::AccountUnavailable
        );
        assert_eq!(
            ReplyFailure::from(SendFailure::from(CHANNEL_SEND_FAILED)),
            ReplyFailure::NotConnected
        );
        assert_eq!(
            ReplyFailure::from(SendFailure::from(CHANNEL_OUTBOUND_DENIED)),
            ReplyFailure::PeerNotAllowed
        );
        assert_eq!(
            ReplyFailure::from(rejected(LARK_BOT_NOT_IN_CHAT)),
            ReplyFailure::BotNotInChat
        );
        assert_eq!(
            ReplyFailure::from(rejected("CHANNEL_PROVIDER_LARK_ERROR_230020")),
            ReplyFailure::Other {
                code: CHANNEL_SEND_REJECTED,
                provider_code: Some("CHANNEL_PROVIDER_LARK_ERROR_230020".into()),
            }
        );
    }
}
