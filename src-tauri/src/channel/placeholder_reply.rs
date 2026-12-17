//! 占位回复：一轮开始先发一条「处理中」，之后的流式快照与最终回复都改写这一条。
//!
//! 给没有输入态、但能改写消息的渠道用（开关在
//! [`ConnectorProvider::uses_placeholder_reply`]）。没有它，对面在模型攒够首段文字之前看到的
//! 是一片安静，与"机器人挂了"分不出来。
//!
//! 占位一旦发出，就必须有人把它收掉：成功时由 [`super::stream_reply::ReplyStream::finish`]
//! 改成全文；失败或没有文字回复时由 [`settle`] 改成固定文案——否则对面会永远看着"处理中"。
use super::ack_waiters::DeliveryOutcome;
use super::config::{ChannelConfig, ConnectorProvider};
use super::generated_inbound::ChannelInboundEvent;
use super::generated_outbound::ChannelOperation;
use super::peer_route::PeerRoute;
use super::stream_reply::{text_message, ReplyStream};

/// 占位消息正文。
pub(super) const PLACEHOLDER_TEXT: &str = "⏳ 正在处理…";
/// 这一轮失败、又没有可安全转述的原因时的收尾文案。
pub(super) const FAILED_TEXT: &str = "这一轮没有完成，请稍后重试。";
/// 这一轮跑完了但没产生文字时的收尾文案。
pub(super) const EMPTY_TEXT: &str = "这一轮已完成，没有需要回复的文字。";
/// 占位首发的幂等键前缀；与流式首发 `stream:` 分开，免得被账本当成同一笔。
const PLACEHOLDER_REQUEST_PREFIX: &str = "placeholder";
/// 收尾改写的幂等键后缀。
const SETTLE_REQUEST_SUFFIX: &str = "settle";

/// 一轮怎么收的尾，决定占位最后显示什么。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Ending {
    /// 失败；带上可以安全转给对面的固定原因（见 `runner::error_reply`）。
    Failed(Option<&'static str>),
    /// 跑完了但没有文字回复。
    Empty,
}

/// 收尾时占位要改成的文字。
pub(super) fn ending_text(ending: Ending) -> &'static str {
    match ending {
        Ending::Failed(Some(reason)) => reason,
        Ending::Failed(None) => FAILED_TEXT,
        Ending::Empty => EMPTY_TEXT,
    }
}

/// 这一轮的回复流：建流，渠道用占位时顺手把占位发出去。
pub(super) async fn start(
    config: &ChannelConfig,
    route: &PeerRoute,
    event: &ChannelInboundEvent,
) -> ReplyStream {
    let provider = ConnectorProvider::from(event.provider);
    let stream = ReplyStream::new(config, route, &event.event_id, provider);
    open(&stream, provider).await;
    stream
}

/// 发出占位并让流式回复接管它。发不出去不算错：退回普通的"攒够首段再发"。
async fn open(stream: &ReplyStream, provider: ConnectorProvider) {
    if !provider.uses_placeholder_reply() {
        return;
    }
    let Some(inner) = &stream.inner else {
        return;
    };
    let mut guard = inner.lock().await;
    let request_id = format!("{PLACEHOLDER_REQUEST_PREFIX}:{}", guard.event_id);
    let outcome = guard
        .deliver(
            request_id,
            ChannelOperation::Send,
            text_message(PLACEHOLDER_TEXT),
        )
        .await;
    match outcome {
        Some(DeliveryOutcome {
            delivered: true,
            provider_message_id: Some(id),
            ..
        }) => guard.pacer.adopt(id),
        _ => tracing::debug!("channel placeholder reply was not delivered"),
    }
}

/// 失败收尾：占位改写成功就什么都不用再发（`None`），否则把可安全转述的原因交还调用方另发。
pub(super) async fn settle_failure(
    stream: &ReplyStream,
    event: &ChannelInboundEvent,
    safe: Option<&'static str>,
) -> Option<&'static str> {
    if settle(stream, event, Ending::Failed(safe)).await {
        return None;
    }
    safe
}

/// 把对面屏幕上那条消息改成收尾文案。返回 `true` 表示对面已经看到，调用方不必再另发。
///
/// 只对用占位的渠道生效：别的渠道没有"处理中"要收，半截的流式消息照旧交给普通回复链路。
pub(super) async fn settle(
    stream: &ReplyStream,
    event: &ChannelInboundEvent,
    ending: Ending,
) -> bool {
    if !ConnectorProvider::from(event.provider).uses_placeholder_reply() {
        return false;
    }
    let Some(inner) = &stream.inner else {
        return false;
    };
    let guard = inner.lock().await;
    let Some(message_id) = guard.pacer.shown_message().map(str::to_owned) else {
        return false;
    };
    let request_id = format!("stream:{}:{SETTLE_REQUEST_SUFFIX}", guard.event_id);
    guard
        .edit(request_id, &message_id, text_message(ending_text(ending)))
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_turn_never_leaves_the_placeholder_saying_processing() {
        for ending in [
            Ending::Failed(None),
            Ending::Empty,
            Ending::Failed(Some("x")),
        ] {
            assert_ne!(ending_text(ending), PLACEHOLDER_TEXT);
            assert!(!ending_text(ending).is_empty());
        }
    }

    #[test]
    fn a_safe_reason_wins_over_the_generic_failure_text() {
        assert_eq!(
            ending_text(Ending::Failed(Some("请先选模型"))),
            "请先选模型"
        );
        assert_eq!(ending_text(Ending::Failed(None)), FAILED_TEXT);
        assert_eq!(ending_text(Ending::Empty), EMPTY_TEXT);
    }
}
