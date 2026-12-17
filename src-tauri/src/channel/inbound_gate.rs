//! 远端对话的入站闸门：哪些入站消息只抄送给钩子、不跑远端对话轮次。
//!
//! 都是失败即关闭的判断——拿不准就不跑：对面看到的最坏结果是"没回"，而不是机器人在群里
//! 对每句话都跑一轮、或把关机期间别人的聊天当成新指令执行。
//!
//! - 别的机器人发的：两个机器人互相回复是死循环（钩子仍能看到，议题收件按 bot 名单处理）；
//! - 补拉回来的历史消息（`message.backfill` 为真，或字段在但类型不对）：所有渠道一律不跑；
//! - 群消息没 @ 本机器人：对 [`ConnectorProvider::reports_mention`] 为真的渠道，缺字段也按没 @；
//!   其余渠道只有显式的 `false` 才不跑（它们的群消息本来就只在被 @ 时推送）。
//!
//! 本机器人自己发的消息（[`is_self_authored`]）连钩子都不抄送，由 [`super::intake_hook`] 处理。
use super::config::ConnectorProvider;
use super::generated_inbound::{ChannelInboundEvent, MESSAGE_BACKFILL_FIELD};

/// `sender` / `peer` 里的通用 id 键（channel-v1 顶层字段，不是 x-field）。
const ID_FIELD: &str = "id";

/// 这条消息为什么不跑远端对话；只进日志，不含任何值。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Hold {
    Bot,
    Backfill,
    NotMentioned,
    Claimed,
    SelfAuthored,
}

impl Hold {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Bot => "bot_sender",
            Self::Backfill => "history_replay",
            Self::NotMentioned => "not_mentioned",
            Self::Claimed => "claimed_by_intake",
            Self::SelfAuthored => "self_authored",
        }
    }
}

/// 发送者就是本账号的机器人（飞书：actor = app_id = account_id）。连接器已经丢弃这类消息，
/// 这里是宿主的兜底：不抄送钩子、不认领、不跑对话。
pub(super) fn is_self_authored(event: &ChannelInboundEvent) -> bool {
    let provider = ConnectorProvider::from(event.provider);
    provider.account_id_is_bot_actor()
        && event
            .sender
            .get(ID_FIELD)
            .and_then(serde_json::Value::as_str)
            .is_some_and(|sender| !sender.is_empty() && sender == event.account_id)
}

/// 补拉事件：显式 `true`，或字段在但不是布尔（不可信的连接器写坏了，按补拉处理）。
pub(super) fn is_backfill(event: &ChannelInboundEvent) -> bool {
    event.message.get(MESSAGE_BACKFILL_FIELD).is_some() && event.message_backfill() != Some(false)
}

/// 不看钩子的那几道闸；`None` 表示可以往下走准入。
pub(super) fn hold(event: &ChannelInboundEvent, is_dm: bool) -> Option<Hold> {
    if event.sender_is_bot() == Some(true) {
        return Some(Hold::Bot);
    }
    if is_backfill(event) {
        return Some(Hold::Backfill);
    }
    if is_dm {
        return None;
    }
    let mentioned = event.message_mentioned();
    let directed = if ConnectorProvider::from(event.provider).reports_mention() {
        mentioned == Some(true)
    } else {
        mentioned != Some(false)
    };
    (!directed).then_some(Hold::NotMentioned)
}
