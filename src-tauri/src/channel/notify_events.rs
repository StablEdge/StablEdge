//! 渠道的两条提醒事件（系统通知方案 R5，N5、N6）：名单外的会话第一次来敲门
//! [`CHANNEL_PEER_PENDING`]，获准会话来了一条消息 [`CHANNEL_INBOUND`]。
//!
//! 每条都做两件事：经 `host::emit` 发给所有窗口（图形版前端据此弹系统通知），同时发宿主提醒事件
//! （`host::attention_inbox`，纯终端宿主据此弹）。负载只放显示用的字段：显示名取 `sender.name`，
//! 拿不到给空串，不拿平台内部 id 顶替；正文只在文字消息时带，先过日志脱敏再裁到 [`SNIPPET_MAX_CHARS`]。
//! 名称常量登记在 [`HOST_EVENTS`]，由 `codegen_ipc::host_events` 并入 `HOST_EVENT`。

use serde::Serialize;

use super::config::ConnectorProvider;
use super::generated_inbound::ChannelInboundEvent;
use super::inbound_message::{InboundMessage, KIND_TEXT};
use crate::host::attention_inbox::{self as inbox, CONTENT_FILE, CONTENT_IMAGE, CONTENT_OTHER};

/// 名单外的会话第一次来敲门（`peer_admission` 记进待批准列表时）。详见 `docs/events.md` §2.73。
pub const CHANNEL_PEER_PENDING: &str = "channel_peer_pending";
/// 获准会话来了一条要跑的消息（`runner::inbound`，对话已落库、起轮之前）。详见 `docs/events.md` §2.74。
pub const CHANNEL_INBOUND: &str = "channel_inbound";
/// codegen 枚举源（规则同 `ipc::constants::events::ALL`）。
pub const HOST_EVENTS: &[(&str, &str)] = &[
    ("CHANNEL_PEER_PENDING", CHANNEL_PEER_PENDING),
    ("CHANNEL_INBOUND", CHANNEL_INBOUND),
];

/// 文字摘要最多这么多字。
pub const SNIPPET_MAX_CHARS: usize = 80;
/// 显示名最多这么多字（防连接器带来超长名字）。
const DISPLAY_MAX_CHARS: usize = 64;
/// channel-v1 通用键：`peer.id`、`sender.name`；`message.type` 里的图片、文件。
const ID_FIELD: &str = "id";
const SENDER_NAME_FIELD: &str = "name";
const MESSAGE_KIND_IMAGE: &str = "image";
const MESSAGE_KIND_FILE: &str = "file";

/// [`CHANNEL_PEER_PENDING`] 的负载。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct ChannelPeerPendingPayload {
    /// 渠道 slug（如 `lark`）。
    pub provider: String,
    /// 会话的路由 id（设置页批准时用），不用于显示。
    pub peer_id: String,
    /// 发消息的人的显示名；拿不到为空串。
    pub peer_display: String,
}

/// [`CHANNEL_INBOUND`] 的负载。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct ChannelInboundPayload {
    pub thread_id: String,
    pub provider: String,
    /// 发消息的人的显示名；拿不到为空串。
    pub sender_display: String,
    /// `text` / `image` / `file` / `other`。
    pub content_kind: String,
    /// 只有 `text` 时有：脱敏后的前 [`SNIPPET_MAX_CHARS`] 字。
    pub snippet: Option<String>,
}

/// 发消息的人的显示名（`sender.name`，裁到 [`DISPLAY_MAX_CHARS`]）；拿不到为空串。待批准账本也用它。
pub(super) fn sender_display(event: &ChannelInboundEvent) -> String {
    event
        .sender
        .get(SENDER_NAME_FIELD)
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .unwrap_or_default()
        .chars()
        .take(DISPLAY_MAX_CHARS)
        .collect()
}

fn provider(event: &ChannelInboundEvent) -> String {
    ConnectorProvider::from(event.provider).slug().to_owned()
}

/// 内容种类与文字摘要。
fn content(message: &InboundMessage) -> (&'static str, Option<String>) {
    match message.kind.as_str() {
        KIND_TEXT if !message.text.is_empty() => {
            let redacted = crate::security::redaction::redact_sensitive(&message.text);
            let snippet: String = redacted.chars().take(SNIPPET_MAX_CHARS).collect();
            (inbox::CONTENT_TEXT, Some(snippet.trim().to_owned()))
        }
        MESSAGE_KIND_IMAGE => (CONTENT_IMAGE, None),
        MESSAGE_KIND_FILE => (CONTENT_FILE, None),
        _ => (CONTENT_OTHER, None),
    }
}

pub(super) fn peer_pending_payload(
    event: &ChannelInboundEvent,
) -> Option<ChannelPeerPendingPayload> {
    let peer_id = event
        .peer
        .get(ID_FIELD)
        .and_then(serde_json::Value::as_str)?;
    Some(ChannelPeerPendingPayload {
        provider: provider(event),
        peer_id: peer_id.to_owned(),
        peer_display: sender_display(event),
    })
}

pub(super) fn inbound_payload(
    event: &ChannelInboundEvent,
    message: &InboundMessage,
    thread_id: &str,
) -> ChannelInboundPayload {
    let (content_kind, snippet) = content(message);
    ChannelInboundPayload {
        thread_id: thread_id.to_owned(),
        provider: provider(event),
        sender_display: sender_display(event),
        content_kind: content_kind.to_owned(),
        snippet,
    }
}

fn emit<T: Serialize + Clone>(name: &str, payload: T) {
    if let Err(error) = crate::host::emit(name, payload) {
        tracing::debug!(%error, event = name, "channel notice not emitted");
    }
}

/// 名单外的会话第一次来敲门：发事件和提醒。
pub(super) fn peer_pending(event: &ChannelInboundEvent) {
    let Some(payload) = peer_pending_payload(event) else {
        return;
    };
    crate::host::attention::publish(inbox::channel_peer_pending(
        &event.account_id,
        &payload.provider,
        &payload.peer_id,
        &payload.peer_display,
    ));
    emit(CHANNEL_PEER_PENDING, payload);
}

/// 获准会话来了一条消息：发事件和提醒。
pub(super) fn inbound(event: &ChannelInboundEvent, message: &InboundMessage, thread_id: &str) {
    let payload = inbound_payload(event, message, thread_id);
    crate::host::attention::publish(inbox::channel_inbound(
        &payload.thread_id,
        &event.event_id,
        &payload.provider,
        &payload.sender_display,
        &payload.content_kind,
        payload.snippet.as_deref(),
    ));
    emit(CHANNEL_INBOUND, payload);
}

#[cfg(test)]
#[path = "notify_events_tests.rs"]
mod tests;
