//! 收件类（新待办、渠道等批准、渠道来信、企业通知待处理 Q-314）的离线推送闸门（系统通知方案 D9）。
//!
//! - 不看投影模式（窗口投影时前端也不推这三类），只看「手机连接（Beta）」与监听就绪（调用方）和
//!   各自开关：渠道来信要偏好 [`PREF_CHANNEL_INBOUND`] 为 `"true"`（缺省不推）；
//! - 文字同电脑系统通知（`notify::mobile_inbox`），隐私档取用户设置与企业上限里更严的一档；
//! - 同一合并组 [`GROUP_THROTTLE`] 内只推第一条，其余只计数（手机打开后看列表与 `inbox.changed`）；
//!   推出去的带合并组（`Notice.group`），走中转时成为 `collapse`，同组下一条在手机上覆盖上一条；
//! - 全局每 [`RATE_WINDOW`] 最多 [`RATE_MAX`] 条，超出丢弃。分发本来就发往每台离线手机，所以按宿主算；
//!   审批、提问不走这里，不受限。
//!
//! 明文 `x`：新待办是最新那条的 intake id，等批准是待批准条目的 key（[`super::super::inbox_key`]）。
use std::collections::{HashMap, VecDeque};
use std::time::{Duration, Instant};

use crate::host::attention::{AttentionEvent, AttentionKind};
use crate::host::attention_inbox as inbox;
use crate::notify::mobile_inbox::{InboxText, MobileInbox};
use crate::notify::policy::GROUP_THROTTLE;

/// 渠道来信推到手机的开关（UI 偏好，`"true"` / `"false"`，缺省不推）。
pub(crate) const PREF_CHANNEL_INBOUND: &str = "notify.push.channel_inbound";
const PREF_TRUE: &str = "true";
/// 收件类推送的全局上限：每 [`RATE_WINDOW`] 最多 [`RATE_MAX`] 条。
const RATE_WINDOW: Duration = Duration::from_secs(60);
const RATE_MAX: usize = 6;

/// 收件类闸门（一个订阅方一份）：记着合并组件数、各组上次推送与最近推送时刻。
#[derive(Default)]
pub(super) struct InboxGate {
    text: MobileInbox,
    sent: VecDeque<Instant>,
    groups: HashMap<String, Instant>,
}

impl InboxGate {
    /// 过闸门：要推就返回文字。不推的也照样计数（同组下一条的「N 条」接着数）。
    pub(super) fn admit(&mut self, event: &AttentionEvent, now: Instant) -> Option<InboxText> {
        let text = self.text.text(event, now)?;
        self.pass(&text.tag, now).then_some(text)
    }

    fn pass(&mut self, tag: &str, now: Instant) -> bool {
        self.groups
            .retain(|_, at| now.saturating_duration_since(*at) < GROUP_THROTTLE);
        if self.groups.contains_key(tag) {
            return false;
        }
        while self
            .sent
            .front()
            .is_some_and(|at| now.saturating_duration_since(*at) >= RATE_WINDOW)
        {
            self.sent.pop_front();
        }
        if self.sent.len() >= RATE_MAX {
            return false;
        }
        self.sent.push_back(now);
        self.groups.insert(tag.to_owned(), now);
        true
    }
}

/// 这一类自己的开关：渠道来信看偏好，其余几类总是要。
pub(super) fn wanted(event: &AttentionEvent) -> bool {
    event.kind != AttentionKind::ChannelInbound || channel_inbound_enabled()
}

fn channel_inbound_enabled() -> bool {
    crate::host::try_app_state().is_some_and(|state| {
        crate::commands::ui_preferences::read_preference(&state.user_root(), PREF_CHANNEL_INBOUND)
            .as_deref()
            == Some(PREF_TRUE)
    })
}

/// 明文 `x`：新待办的 intake id、等批准条目的 key；缺字段或别的种类 `None`。
pub(super) fn item_id(event: &AttentionEvent) -> Option<String> {
    let param = |key: &str| {
        event
            .body_params
            .get(key)
            .map(String::as_str)
            .filter(|value| !value.is_empty())
    };
    match event.kind {
        AttentionKind::TodoNew => param(inbox::PARAM_INTAKE_ID).map(str::to_owned),
        AttentionKind::ChannelPeerPending => Some(super::super::inbox_key::encode(
            param(inbox::PARAM_ACCOUNT_ID)?,
            param(inbox::PARAM_PEER_ID)?,
        )),
        _ => None,
    }
}

#[cfg(test)]
#[path = "push_watch_inbox_tests.rs"]
mod tests;
