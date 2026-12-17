//! 流式回复：一轮还在跑，对面就看着回复在同一条消息里一段段长出来。
//!
//! 远端一轮常跑一分钟以上，一次性发全文意味着对面这段时间什么都看不到。做法是先发一条，
//! 再按节奏改写它（`edit` 操作），最后一次改写成完整回复。
//!
//! 三条约束决定了节奏：
//!
//! * **改写次数有上限。** 飞书一条消息最多改 20 次，超了就只能另发。中途最多改
//!   [`MAX_PARTIAL_EDITS`] 次，留一次给收尾。
//! * **任何一步失败就停。** 半路断了的流不再尝试，收尾时交还给普通回复链路另发一条全文；
//!   宁可多一条消息，也不能让对面停在半截。
//! * **只走过程快照。** 推的是 `run_headless_turn` 已经在给桌面端落库的那些快照，不另开一条
//!   流；内容与最终回复同源（只取 `assistant_final`），思考和工具输出照旧不出去。
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::Mutex;

use super::ack_waiters::DeliveryOutcome;
use super::config::{ChannelConfig, ConnectorProvider};
use super::generated_outbound::{ChannelOperation, ChannelOutboundRequest};
use super::outbound_text::{self, Speaker};
use super::peer_route::PeerRoute;
use crate::commands::agent::headless_transcript::SEG_FINAL;
use crate::commands::storage::channel_threads::TurnSegment;

/// 两次推送的最小间隔。再密对面看着是在闪，改写次数也会在长回答的前半段就用完。
const PUSH_INTERVAL: Duration = Duration::from_millis(1500);
/// 中途改写的次数上限（飞书 20 次，留一次给收尾）。
const MAX_PARTIAL_EDITS: u32 = 18;
/// 首发前至少要有这么多字：一两个字就发出一条、紧接着又改，读起来像出错了。
const MIN_FIRST_CHARS: usize = 20;
/// 未完成时缀在末尾，告诉对面后面还有。
const PARTIAL_SUFFIX: &str = " …";
/// 单次推送等 ack 的时限。推送跑在读模型输出的间隙里，等太久会拖慢整轮。
const ACK_TIMEOUT: Duration = Duration::from_secs(15);
/// 中途推送带、收尾不带：要显式结束流的平台（企业微信 `stream.finish`）靠它认最后一帧。
const PARTIAL_FLAG: &str = "partial";

#[derive(Clone)]
pub(super) struct ReplyStream {
    pub(super) inner: Option<Arc<Mutex<Stream>>>,
}

pub(super) struct Stream {
    config: ChannelConfig,
    route: PeerRoute,
    pub(super) event_id: String,
    pub(super) pacer: Pacer,
}

impl ReplyStream {
    /// 不支持改写消息的渠道拿到的是一个空壳：`push` 什么都不做，`finish` 永远交还普通回复。
    pub(super) fn new(
        config: &ChannelConfig,
        route: &PeerRoute,
        event_id: &str,
        provider: ConnectorProvider,
    ) -> Self {
        let inner = provider.supports_streaming().then(|| {
            Arc::new(Mutex::new(Stream {
                config: config.clone(),
                route: route.clone(),
                event_id: event_id.to_owned(),
                pacer: Pacer::default(),
            }))
        });
        Self { inner }
    }

    /// 一次过程快照到了：到点了就把回复推到对面。
    pub(super) async fn push(&self, segments: &[TurnSegment]) {
        let Some(inner) = &self.inner else {
            return;
        };
        let text = reply_text(segments);
        let mut stream = inner.lock().await;
        stream.push(text.trim()).await;
    }

    /// 把那条消息改成完整回复。返回 `true` 表示对面已经看到全文，调用方不必再发。
    pub(super) async fn finish(&self, reply: &str) -> bool {
        let Some(inner) = &self.inner else {
            return false;
        };
        let stream = inner.lock().await;
        let Some(message_id) = stream.pacer.target() else {
            return false;
        };
        let request_id = format!("stream:{}:final", stream.event_id);
        stream
            .edit(request_id, &message_id, text_message(reply))
            .await
    }
}

impl Stream {
    async fn push(&mut self, text: &str) {
        let now = Instant::now();
        let delivered = match self.pacer.next(text, now) {
            Step::Wait => return,
            Step::Send => {
                let request_id = format!("stream:{}", self.event_id);
                let message = partial_message(&format!("{text}{PARTIAL_SUFFIX}"));
                match self
                    .deliver(request_id, ChannelOperation::Send, message)
                    .await
                {
                    Some(DeliveryOutcome {
                        delivered: true,
                        provider_message_id: Some(id),
                        ..
                    }) => {
                        self.pacer.message_id = Some(id);
                        true
                    }
                    _ => false,
                }
            }
            Step::Edit(message_id) => {
                self.pacer.edits += 1;
                let request_id = format!("stream:{}:{}", self.event_id, self.pacer.edits);
                let partial = format!("{text}{PARTIAL_SUFFIX}");
                self.edit(request_id, &message_id, partial_message(&partial))
                    .await
            }
        };
        self.pacer.record(text, now, delivered);
    }

    pub(super) async fn edit(
        &self,
        request_id: String,
        message_id: &str,
        mut message: serde_json::Value,
    ) -> bool {
        message["target_message_id"] = serde_json::json!(message_id);
        let outcome = self
            .deliver(request_id, ChannelOperation::Edit, message)
            .await;
        if let Some(DeliveryOutcome {
            delivered: false,
            error_code,
            ..
        }) = &outcome
        {
            tracing::info!(
                error_code = error_code.as_deref().unwrap_or(""),
                "channel streamed reply edit rejected"
            );
        }
        outcome.is_some_and(|outcome| outcome.delivered)
    }

    /// 发一笔并等它的 ack：首发要从 ack 里拿到消息 id，改写要知道成没成。
    pub(super) async fn deliver(
        &self,
        request_id: String,
        operation: ChannelOperation,
        message: serde_json::Value,
    ) -> Option<DeliveryOutcome> {
        let channel = &crate::host::app_state().channel;
        let request = ChannelOutboundRequest {
            schema_version: 1,
            delivery_id: uuid::Uuid::new_v4().to_string(),
            request_id,
            provider: self.route.provider,
            account_id: self.route.account_id.clone(),
            peer: self.route.peer.clone(),
            operation,
            message,
            attachment_refs: Vec::new(),
            reply_target: self.route.reply_target.clone(),
        };
        channel
            .reserve_outbound(&self.config, &request)
            .await
            .ok()?;
        let encoded = serde_json::to_value(&request).ok()?;
        let ack = channel.watch_delivery(&request.delivery_id).await;
        if channel.lifecycle.deliver(&encoded).await.is_err() {
            channel.forget_delivery(&request.delivery_id).await;
            return None;
        }
        match tokio::time::timeout(ACK_TIMEOUT, ack).await {
            Ok(Ok(outcome)) => Some(outcome),
            _ => {
                channel.forget_delivery(&request.delivery_id).await;
                None
            }
        }
    }
}

pub(super) fn text_message(text: &str) -> serde_json::Value {
    outbound_text::text_message(text, Speaker::Agent)
}

fn partial_message(text: &str) -> serde_json::Value {
    let mut message = text_message(text);
    message[PARTIAL_FLAG] = serde_json::Value::Bool(true);
    message
}

/// 与 `TurnTranscript::reply` 同口径：只取最终回复段，按出现顺序拼起来。
fn reply_text(segments: &[TurnSegment]) -> String {
    segments
        .iter()
        .filter(|segment| segment.seg_type == SEG_FINAL)
        .map(|segment| segment.content.as_str())
        .collect()
}

/// 推送节奏，不碰网络，便于直接断言。
#[derive(Default)]
pub(super) struct Pacer {
    message_id: Option<String>,
    shown: String,
    edits: u32,
    last_push: Option<Instant>,
    broken: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum Step {
    Wait,
    Send,
    Edit(String),
}

impl Pacer {
    fn next(&self, text: &str, now: Instant) -> Step {
        if self.broken || text == self.shown {
            return Step::Wait;
        }
        if self
            .last_push
            .is_some_and(|at| now.duration_since(at) < PUSH_INTERVAL)
        {
            return Step::Wait;
        }
        match &self.message_id {
            None if text.chars().count() >= MIN_FIRST_CHARS => Step::Send,
            None => Step::Wait,
            Some(_) if self.edits >= MAX_PARTIAL_EDITS => Step::Wait,
            Some(id) => Step::Edit(id.clone()),
        }
    }

    fn record(&mut self, text: &str, now: Instant, delivered: bool) {
        if !delivered {
            self.broken = true;
            return;
        }
        text.clone_into(&mut self.shown);
        self.last_push = Some(now);
    }

    /// 收尾要改写的那条消息；流半路断了就没有——全文交还普通回复另发。
    fn target(&self) -> Option<String> {
        (!self.broken).then(|| self.message_id.clone()).flatten()
    }

    /// 接管一条已发出的占位消息：之后的快照都改写它，不再另发首条。
    pub(super) fn adopt(&mut self, message_id: String) {
        self.message_id = Some(message_id);
    }

    /// 不论流断没断，对面屏幕上挂着的那条消息。
    pub(super) fn shown_message(&self) -> Option<&str> {
        self.message_id.as_deref()
    }
}

#[cfg(test)]
mod tests;
