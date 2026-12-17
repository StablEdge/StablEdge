//! 投递提示：某些出站失败要让桌面端的人知道，而不只是进日志。
//!
//! # 为什么需要它
//!
//! 有的渠道只允许在对方来消息后的一段时间里、有限次数地回复（被动回复窗口）。agent 跑得久了，
//! 回复会因为窗口过期或次数用完被平台拒掉——对面什么都没收到，而发起这一轮的人不在电脑前，
//! 桌面端也看不出任何异常。这类失败的处置只有一个：请对方再发一条消息重新打开窗口，所以必须
//! 告诉人，而不是让 agent 重试。
//!
//! # 只提示白名单里的码
//!
//! 其余失败（上传被拒、凭据失效）各有自己的落点（工具返回值、设置页的最近错误），在这里再弹一
//! 次只会变成噪声。以后别的渠道有同性质的码，加进 [`NOTICE_CODES`] 即可，事件本身不带渠道名。
//!
//! # 节流
//!
//! 窗口过期后，同一轮里剩下的每条投递都会撞上同一个码。同一会话、同一个码在
//! [`NOTICE_THROTTLE_MS`] 内只提示一次。
//!
//! payload 不带消息正文，peer 只给不可逆的短摘要：它只用于前端区分"是不是同一个人"。
use super::config::ConnectorProvider;
use super::generated_outbound::{ChannelOperation, ChannelOutboundRequest};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::VecDeque;

/// 会触发提示的失败码；与 `connector_app/providers/qq_api.py` 的同名常量一致。
pub const NOTICE_CODES: &[&str] = &[
    "CHANNEL_REPLY_WINDOW_EXPIRED",
    "CHANNEL_REPLY_QUOTA_EXHAUSTED",
];
/// 同一会话、同一失败码的提示间隔。
pub const NOTICE_THROTTLE_MS: i64 = 10 * 60 * 1000;
/// 记多少条等 ack 的投递；超出时最早的先走（连接器崩溃时 ack 永远不会来）。
const PENDING_CAPACITY: usize = 64;
/// 节流表的上限；超出时最早提示过的先走。
const THROTTLE_CAPACITY: usize = 128;
/// peer 摘要保留的十六进制位数；只用于区分，不用于还原。
const PEER_DIGEST_HEX_CHARS: usize = 12;

/// `channel_delivery_notice` 事件载荷，见 `docs/events.md` §2.45。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DeliveryNotice {
    pub provider: String,
    pub account_id: String,
    pub peer: String,
    pub error_code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<String>,
}

/// 一条已交给连接器、还没回 ack 的投递是发给谁的。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeliveryTarget {
    pub provider: String,
    pub account_id: String,
    pub peer_id: String,
    pub thread_id: Option<String>,
}

impl DeliveryTarget {
    /// 只记对面会看到内容的投递（文字、文件）并返回它的 peer id；typing 一类失败了对面也不缺
    /// 什么，记了只会挤掉真正的投递。
    pub fn peer_worth_tracking(request: &ChannelOutboundRequest) -> Option<&str> {
        if !matches!(
            request.operation,
            ChannelOperation::Send | ChannelOperation::File
        ) {
            return None;
        }
        request.peer.get("id").and_then(serde_json::Value::as_str)
    }

    pub fn of(request: &ChannelOutboundRequest, thread_id: Option<String>) -> Self {
        Self {
            provider: ConnectorProvider::from(request.provider).slug().to_owned(),
            account_id: request.account_id.clone(),
            peer_id: Self::peer_worth_tracking(request)
                .unwrap_or_default()
                .to_owned(),
            thread_id,
        }
    }
}

#[derive(Debug, Default)]
pub struct DeliveryNotices {
    pending: VecDeque<(String, DeliveryTarget)>,
    last_notified: VecDeque<(String, i64)>,
}

impl DeliveryNotices {
    /// 记下这条投递发给谁；ack 帧只带 `delivery_id`，不记就不知道该提示哪个会话。
    pub fn track(&mut self, delivery_id: &str, target: DeliveryTarget) {
        if self.pending.len() >= PENDING_CAPACITY {
            self.pending.pop_front();
        }
        self.pending.push_back((delivery_id.to_owned(), target));
    }

    /// [`Self::on_ack`] 取当前时间；宿主运行时走这里，测试直接给时间。
    pub fn settle(
        &mut self,
        delivery_id: &str,
        error_code: Option<&str>,
    ) -> Option<DeliveryNotice> {
        self.on_ack(
            delivery_id,
            error_code,
            chrono::Utc::now().timestamp_millis(),
        )
    }

    /// ack 回来了：清账，并判断要不要提示。
    pub fn on_ack(
        &mut self,
        delivery_id: &str,
        error_code: Option<&str>,
        now_ms: i64,
    ) -> Option<DeliveryNotice> {
        let index = self
            .pending
            .iter()
            .position(|(pending, _)| pending == delivery_id)?;
        let (_, target) = self.pending.remove(index)?;
        let code = error_code.filter(|code| NOTICE_CODES.contains(code))?;
        let peer = peer_digest(&target);
        let key = format!("{peer}:{code}");
        if !self.should_notify(&key, now_ms) {
            return None;
        }
        Some(DeliveryNotice {
            provider: target.provider,
            account_id: target.account_id,
            peer,
            error_code: code.to_owned(),
            thread_id: target.thread_id,
        })
    }

    fn should_notify(&mut self, key: &str, now_ms: i64) -> bool {
        if let Some(slot) = self.last_notified.iter_mut().find(|(seen, _)| seen == key) {
            if now_ms - slot.1 < NOTICE_THROTTLE_MS {
                return false;
            }
            slot.1 = now_ms;
            return true;
        }
        if self.last_notified.len() >= THROTTLE_CAPACITY {
            self.last_notified.pop_front();
        }
        self.last_notified.push_back((key.to_owned(), now_ms));
        true
    }
}

/// provider + 账号 + peer 一起摘要：不同账号下同名的 peer id 不是同一个人。
fn peer_digest(target: &DeliveryTarget) -> String {
    let digest = Sha256::digest(
        format!(
            "{}:{}:{}",
            target.provider, target.account_id, target.peer_id
        )
        .as_bytes(),
    );
    format!("{digest:x}")
        .chars()
        .take(PEER_DIGEST_HEX_CHARS)
        .collect()
}

pub fn emit_if_any(notice: Option<DeliveryNotice>) {
    if let Some(notice) = notice {
        emit(&notice);
    }
}

/// 广播给前端；best-effort，前端不在时这条提示就丢了，失败本身仍在日志里。
fn emit(notice: &DeliveryNotice) {
    let Ok(app) = crate::host::context() else {
        return;
    };
    if let Err(error) = app.emit(
        crate::ipc::constants::events::CHANNEL_DELIVERY_NOTICE,
        notice,
    ) {
        tracing::warn!(%error, code = %notice.error_code, "emit channel_delivery_notice failed");
    }
}

#[cfg(test)]
#[path = "delivery_notice/tests.rs"]
mod tests;
