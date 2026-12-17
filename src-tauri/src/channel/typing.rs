//! "对方正在输入" 指示。
//!
//! 它存在的理由只有一个：远端一轮常跑一分钟以上，而这段时间在对方的聊天窗口里与"机器人挂
//! 了"完全无法区分。一个输入态就能把"没反应"变成"在想"。
//!
//! 三条规则决定了它的实现形状：
//!
//! * **只发给看得见它的渠道。** 每一轮会为它多发两笔出站投递（开、关），发给不支持的渠道
//!   就是纯噪声，还各占一格出站账本。开关在 [`ConnectorProvider::supports_typing`]。
//! * **失败不上升。** 它没有内容，送不到什么也不影响。把它当成一次真实投递失败去重试，只
//!   会在日志里和真正的送达失败混在一起。
//! * **幂等键带上 `active`。** 同一条入站事件的"开"与"关"是两笔；不区分的话出站账本会把后
//!   一笔当成重复投递吞掉，对面就永远停在"正在输入"。
use super::config::{ChannelConfig, ConnectorProvider};
use super::generated_inbound::ChannelInboundEvent;
use super::generated_outbound::{ChannelOperation, ChannelOutboundRequest};
use crate::state::AppState;

/// 给对面发一次"正在输入 / 停止输入"。`failed` 只在停止时有意义：飞书据此把"处理中"表情
/// 换成失败标记，其它渠道忽略它。
pub(super) async fn signal(
    state: &AppState,
    config: &ChannelConfig,
    event: &ChannelInboundEvent,
    active: bool,
    failed: bool,
) {
    if !ConnectorProvider::from(event.provider).supports_typing() {
        return;
    }
    let request = ChannelOutboundRequest {
        schema_version: 1,
        delivery_id: uuid::Uuid::new_v4().to_string(),
        request_id: format!("typing:{}:{active}", event.event_id),
        provider: super::thread_identity::outbound_provider(event.provider),
        account_id: event.account_id.clone(),
        peer: event.peer.clone(),
        operation: ChannelOperation::Typing,
        message: serde_json::json!({"active": active, "failed": failed}),
        attachment_refs: Vec::new(),
        reply_target: event.reply_target.clone(),
    };
    if state
        .channel
        .reserve_outbound(config, &request)
        .await
        .is_err()
    {
        return;
    }
    let Ok(encoded) = serde_json::to_value(&request) else {
        return;
    };
    if let Err(code) = state.channel.lifecycle.deliver(&encoded).await {
        tracing::debug!(code, active, "channel typing signal could not be delivered");
    }
}
