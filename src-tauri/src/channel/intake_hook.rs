//! 入站事件的旁路出口：每条通过协议解析的入站消息，在准入之前都抄送一份给已安装的钩子。
//!
//! 给外部触发（议题收件 41-3，见 `issues::intake::channel_hook`）用：远端控制只跑放行会话里的
//! 对话，而议题收件关心的恰恰是"群里有人 @ 了机器人"这类信号，其中有的来自别的机器人、有的
//! 来自离线补拉。所以钩子放在**准入之前**，且对所有渠道同口径——渠道 provider 只负责把平台
//! 事件规范化进 channel-v1，不知道钩子的存在。
//!
//! 钩子只读、不能改事件；它的回答只有一个：这条消息是不是它认领的任务（[`Claim`]）。认领的
//! 消息不再跑远端对话——同一条消息两边都跑，等于绕过 41-3 的「本人决定」，对面也会收到两份答复。
//! 钩子之外还有几道不看钩子的闸（机器人、补拉、群里没 @），见 [`super::inbound_gate`]。
use std::sync::OnceLock;

use super::config::ChannelConfig;
use super::gateway::PEER_THREAD_FIELD;
use super::generated_inbound::ChannelInboundEvent;
use super::inbound_gate::{self, Hold};
use crate::state::AppState;

/// `peer` 里的工作区 / 团队 id（Slack 的 team）。
const PEER_WORKSPACE_FIELD: &str = "workspace";
/// `peer` / `sender` 里的通用 id 与 `peer.type`、`message.text`（channel-v1 顶层通用键）。
const ID_FIELD: &str = "id";
const PEER_TYPE_FIELD: &str = "type";
const MESSAGE_TEXT_FIELD: &str = "text";
/// `sender` 里的显示名。
const SENDER_NAME_FIELD: &str = "name";
/// `message` 里的永久链接。
const MESSAGE_PERMALINK_FIELD: &str = "permalink";
/// `peer.type` 里表示私聊的取值。
const PEER_TYPE_DIRECT: &str = "dm";

/// 规范化后的入站信号。字段都取自 channel-v1 的通用键或生成的 accessor，不带渠道名。
// 工作区、消息串、显示名、永久链接是给 Slack 来源（0.4.6）预留的通用字段，飞书钩子暂不读。
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboundSignal {
    /// channel-v1 的 provider slug。
    pub provider: &'static str,
    pub account_id: String,
    /// 工作区 / 团队（Slack team）；平台没有这一层时为 `None`。
    pub workspace: Option<String>,
    /// 会话（频道 / 群 / 私聊）id，即 `peer.id`。
    pub conversation: String,
    /// 平台消息 id（飞书 message_id，Slack `ts`）。
    pub message_id: Option<String>,
    /// 所在消息串，取 `peer.thread`（Slack `thread_ts`）。飞书不带 peer.thread（那会改远端对话
    /// 身份），恒为 `None`；它的回复链看 [`Self::root_id`]。
    pub thread: Option<String>,
    /// 回复链的根消息 id（飞书 root_id）；本身就是根消息时为 `None`。
    pub root_id: Option<String>,
    /// 消息在平台上的创建时间（毫秒）；实时与补拉两条路径同值。
    pub create_time_ms: Option<i64>,
    pub sender_id: String,
    pub sender_name: Option<String>,
    pub is_bot: bool,
    pub permalink: Option<String>,
    pub text: String,
    /// 这条消息是否 @ 了本机器人；字段缺失或类型不对时为 `false`。
    pub is_mention: bool,
    pub is_dm: bool,
    /// 来自离线补拉（见 [`inbound_gate::is_backfill`]，类型不对也算）。
    pub is_backfill: bool,
    /// 这个会话此刻在本账号的放行名单里（宿主配置，非连接器自报）。撤销放行后为 `false`，
    /// 钩子据此失败即关闭：不入列、不发回执。
    pub peer_allowed: bool,
}

/// 钩子对一条消息的回答。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Claim {
    /// 只是看到了，照常往下走远端控制。
    Observed,
    /// 这是派给议题收件的任务：不跑远端对话，回执由钩子自己发。
    Claimed,
}

/// 外部触发的接入点。实现必须快速返回：它跑在严格串行的入站队列上。
pub trait IntakeHook: Send + Sync {
    fn on_inbound(&self, signal: &InboundSignal) -> Claim;
}

static HOOK: OnceLock<Box<dyn IntakeHook>> = OnceLock::new();

/// 安装钩子；进程内只能装一次，重复安装返回 `false` 且不替换。
pub fn install(hook: Box<dyn IntakeHook>) -> bool {
    HOOK.set(hook).is_ok()
}

/// 抄送这条入站事件；返回这条消息要不要继续跑远端对话。
///
/// 不跑时顺手丢掉它在内存里的附件字节——它们不会再有人认领。
pub(super) async fn observe(
    state: &AppState,
    event: &ChannelInboundEvent,
    attachment_ids: &[String],
) -> bool {
    let peer_allowed = {
        let config = state.user_config.read().await;
        peer_allowed(&config.channel_config, event)
    };
    let held = dispatch_to(HOOK.get().map(|hook| &**hook), event, peer_allowed);
    if let Some(hold) = held {
        state.channel.discard_attachments(attachment_ids).await;
        tracing::debug!(reason = hold.as_str(), "channel inbound observed, no turn");
    }
    held.is_none()
}

/// 纯逻辑部分：给定钩子（可空）分发；返回不跑远端对话的原因，`None` 表示照常往下走。
///
/// 本机器人自己发的连钩子都不给；其余消息先抄送钩子，再过不看钩子的闸，最后看钩子是否认领。
fn dispatch_to(
    hook: Option<&dyn IntakeHook>,
    event: &ChannelInboundEvent,
    peer_allowed: bool,
) -> Option<Hold> {
    if inbound_gate::is_self_authored(event) {
        return Some(Hold::SelfAuthored);
    }
    let signal = InboundSignal {
        peer_allowed,
        ..signal(event)
    };
    let claim = hook.map_or(Claim::Observed, |hook| hook.on_inbound(&signal));
    if let Some(hold) = inbound_gate::hold(event, signal.is_dm) {
        return Some(hold);
    }
    (claim == Claim::Claimed).then_some(Hold::Claimed)
}

/// 与入站裁决（[`super::policy::authorize_inbound`]）同一口径：渠道开着、账号开着、会话在名单里。
fn peer_allowed(config: &ChannelConfig, event: &ChannelInboundEvent) -> bool {
    super::policy::authorize_inbound(config, event).is_ok()
}

/// channel-v1 事件 → 规范化信号。缺字段一律按"没有"处理，不拒收；`peer_allowed` 恒为 `false`，
/// 由 [`observe`] 按宿主配置补上。
pub fn signal(event: &ChannelInboundEvent) -> InboundSignal {
    let text_of = |value: &serde_json::Value, key: &str| {
        value
            .get(key)
            .and_then(serde_json::Value::as_str)
            .filter(|item| !item.trim().is_empty())
            .map(str::to_owned)
    };
    let owned = |value: Option<&str>| {
        value
            .filter(|item| !item.trim().is_empty())
            .map(str::to_owned)
    };
    InboundSignal {
        provider: super::config::ConnectorProvider::from(event.provider).slug(),
        account_id: event.account_id.clone(),
        workspace: text_of(&event.peer, PEER_WORKSPACE_FIELD),
        conversation: text_of(&event.peer, ID_FIELD).unwrap_or_default(),
        message_id: owned(event.message_id()),
        thread: text_of(&event.peer, PEER_THREAD_FIELD),
        root_id: owned(event.message_root_id()),
        create_time_ms: event.message_create_time_ms(),
        sender_id: text_of(&event.sender, ID_FIELD).unwrap_or_default(),
        sender_name: text_of(&event.sender, SENDER_NAME_FIELD),
        is_bot: event.sender_is_bot().unwrap_or(false),
        permalink: text_of(&event.message, MESSAGE_PERMALINK_FIELD),
        text: text_of(&event.message, MESSAGE_TEXT_FIELD).unwrap_or_default(),
        is_mention: event.message_mentioned().unwrap_or(false),
        is_dm: event
            .peer
            .get(PEER_TYPE_FIELD)
            .and_then(serde_json::Value::as_str)
            == Some(PEER_TYPE_DIRECT),
        is_backfill: inbound_gate::is_backfill(event),
        peer_allowed: false,
    }
}

#[cfg(test)]
#[path = "intake_hook/tests.rs"]
mod tests;
