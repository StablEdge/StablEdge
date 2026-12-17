//! 飞书来源的回复（拒绝通知）经远端控制渠道发出：挂在原消息下，带跨设备稳定的去重键。
//!
//! 发送通道不可用不是这条回复的错：未选飞书账号、账号停用、连接器没连上、会话没放行时保持
//! pending 延后再看（[`Settlement::Defer`]），不计失败次数，永远不会因此判成 failed——选好账号或
//! 恢复连接后照样能发出去。机器人不在群里（230002，常见于换了一个飞书应用后）重试也没用，
//! 直接标为 failed 并给出具名错误，等本人把机器人拉进群后点重试。
//!
//! 实际发送抽象成 [`ChannelReplier`]：生产走 `AppState` 上的 channel，测试注入假实现。

use super::channel_constants::{CHANNEL_ID_SEPARATOR, CHANNEL_LINK_PREFIX, CHANNEL_REPLY_DEFER_MS};
use super::dedupe_key::dedupe_key;
use super::reply_queue::{ClaimedEffect, Settlement};
use super::settings::FeishuIntakeSettings;
use crate::channel::config::ConnectorProvider;
use crate::channel::intake_reply::{IntakeReply, ReplyFailure};
use crate::issues::codes::{
    IssueError, ISSUE_INTAKE_CHANNEL_ACCOUNT_UNAVAILABLE, ISSUE_INTAKE_CHANNEL_NOT_CONNECTED,
    ISSUE_INTAKE_CHANNEL_PEER_NOT_ALLOWED, ISSUE_INTAKE_FEISHU_BOT_NOT_IN_CHAT,
    ISSUE_INTAKE_FEISHU_NOT_MIGRATED, ISSUE_INTAKE_REPLY_FAILED,
};
use futures_util::future::BoxFuture;

/// 经渠道发一条回复并等 ack。
pub trait ChannelReplier: Send + Sync {
    fn reply<'a>(&'a self, reply: IntakeReply<'a>) -> BoxFuture<'a, Result<(), ReplyFailure>>;
}

/// 生产实现：每次从 `AppState` 取 channel（与入站钩子同口径，切换账号后自然换配置）。
#[derive(Debug, Default)]
pub struct AppChannelReplier;

impl ChannelReplier for AppChannelReplier {
    fn reply<'a>(&'a self, reply: IntakeReply<'a>) -> BoxFuture<'a, Result<(), ReplyFailure>> {
        Box::pin(async move {
            let state = crate::host::app_state();
            crate::channel::intake_reply::send(state, &reply).await
        })
    }
}

/// 链接 `feishu:<chat>/<message>` 里的会话 id。
pub fn chat_of_link(link: &str) -> Option<&str> {
    let rest = link.strip_prefix(CHANNEL_LINK_PREFIX)?;
    let (chat, message) = rest.split_once(CHANNEL_ID_SEPARATOR)?;
    (!chat.is_empty() && !message.is_empty()).then_some(chat)
}

fn defer(code: &'static str, message: &str, now: i64) -> Settlement {
    Settlement::Defer {
        reason: IssueError::new(code, message).to_string(),
        until: now + CHANNEL_REPLY_DEFER_MS,
    }
}

/// 发送结果 → 回复队列的结算方式。
pub fn settlement_for(result: Result<(), ReplyFailure>, now: i64) -> Settlement {
    match result {
        Ok(()) => Settlement::Sent,
        Err(ReplyFailure::AccountUnavailable) => defer(
            ISSUE_INTAKE_CHANNEL_ACCOUNT_UNAVAILABLE,
            "远端控制的飞书账号不存在、已停用，或远端控制已关闭",
            now,
        ),
        Err(ReplyFailure::NotConnected) => defer(
            ISSUE_INTAKE_CHANNEL_NOT_CONNECTED,
            "远端控制的连接器没有连上",
            now,
        ),
        Err(ReplyFailure::PeerNotAllowed) => defer(
            ISSUE_INTAKE_CHANNEL_PEER_NOT_ALLOWED,
            "这个群不在远端控制的放行名单里",
            now,
        ),
        Err(ReplyFailure::BotNotInChat) => Settlement::Fatal(
            IssueError::new(
                ISSUE_INTAKE_FEISHU_BOT_NOT_IN_CHAT,
                "机器人不在这个群里：把远端控制的飞书机器人拉进群后再重试",
            )
            .to_string(),
        ),
        Err(ReplyFailure::Other {
            code,
            provider_code,
        }) => Settlement::Retry(
            IssueError::new(
                ISSUE_INTAKE_REPLY_FAILED,
                format!("{code} {}", provider_code.as_deref().unwrap_or_default()),
            )
            .to_string(),
        ),
    }
}

/// 发一条飞书来源的回复（拒绝通知或完成回写）。`link` 是这条待接入的链接，`effect.target`
/// 是原消息 id；去重键按副作用种类派生，同一触发的拒绝通知与完成回写互不覆盖。
pub async fn send(
    channel: Option<&dyn ChannelReplier>,
    feishu: &FeishuIntakeSettings,
    effect: &ClaimedEffect,
    link: &str,
    now: i64,
) -> Settlement {
    if !feishu.uses_channel() {
        return defer(
            ISSUE_INTAKE_FEISHU_NOT_MIGRATED,
            "飞书派任务还没有选择远端控制里的飞书账号",
            now,
        );
    }
    let Some(channel) = channel else {
        return settlement_for(Err(ReplyFailure::NotConnected), now);
    };
    let Some(chat) = chat_of_link(link) else {
        return Settlement::Fatal(
            IssueError::new(
                ISSUE_INTAKE_REPLY_FAILED,
                "这条待接受的链接不是飞书会话消息",
            )
            .to_string(),
        );
    };
    let key = dedupe_key(&effect.intake_id, effect.kind);
    let reply = IntakeReply {
        provider: ConnectorProvider::Lark,
        account_id: feishu.account_id.trim(),
        peer_id: chat,
        message_id: &effect.target,
        text: &effect.body,
        dedupe_key: &key,
    };
    settlement_for(channel.reply(reply).await, now)
}
