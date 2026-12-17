//! 收件类提醒（系统通知方案 R4、R5）：新待办 [`AttentionKind::TodoNew`]、渠道里名单外的会话等批准
//! [`AttentionKind::ChannelPeerPending`]、渠道来信 [`AttentionKind::ChannelInbound`]、企业通知待处理
//! [`AttentionKind::NoticePending`]（Q-314）。不来自 agent 流，由发起处（`issues::intake::notify_new`、
//! `channel::notify_events`、`sync::notifications_attention`）用这里的构造函数造好，经
//! [`super::attention::publish`] 发。
//!
//! 订阅方：纯终端宿主的系统通知（`notify::triggers_inbox` 按 `chat:osNotify.*` 键渲染）；两种宿主的手机
//! 离线推送（方案 D9，`mobile::push_watch`，文字同一套）。图形版前端订 webview 事件自己发，不看这里。
//! 都不归属 agent 流（`stream_id` 为空），只有渠道来信带 `thread_id`。`body_params` 只放原始字段，
//! 文字由订阅方按自己的语言拼。

use std::collections::BTreeMap;

use super::attention::{AttentionEvent, AttentionKind, PARAM_TEXT_MAX_CHARS};

/// `body_params` 的键。
pub const PARAM_COUNT: &str = "count";
pub const PARAM_INTAKE_ID: &str = "intake_id";
/// 待接入来源（`IntakeSource` 的线上名）；这一批来源不止一种时为空串。
pub const PARAM_SOURCE: &str = "source";
pub const PARAM_TITLE: &str = "title";
/// 渠道 slug（`ConnectorProvider::slug`）。
pub const PARAM_PROVIDER: &str = "provider";
/// 渠道账号 id（只有等批准带：手机放行 / 忽略要用 account + peer 定位条目）。
pub const PARAM_ACCOUNT_ID: &str = "account_id";
pub const PARAM_PEER_ID: &str = "peer_id";
/// 显示名；拿不到名字时为空串（不放平台内部 id）。
pub const PARAM_PEER_DISPLAY: &str = "peer_display";
pub const PARAM_SENDER_DISPLAY: &str = "sender_display";
/// 取值见 `CONTENT_*`。
pub const PARAM_CONTENT_KIND: &str = "content_kind";
/// 来信内容的种类（也是 webview 事件 `channel_inbound.content_kind` 的取值）。
pub const CONTENT_TEXT: &str = "text";
pub const CONTENT_IMAGE: &str = "image";
pub const CONTENT_FILE: &str = "file";
pub const CONTENT_OTHER: &str = "other";
/// 只有文字消息带：脱敏后的前 80 字。
pub const PARAM_SNIPPET: &str = "snippet";

/// 去重键前缀（同一件只提醒一次）；合并组 tag 由订阅方定。
const KEY_TODO_NEW: &str = "todo-new:";
const KEY_CHANNEL_PEER: &str = "channel-peer:";
const KEY_CHANNEL_INBOUND: &str = "channel-inbound:";
#[cfg_attr(feature = "me", allow(dead_code))] // 企业通知来自统一同步，Me 没有
const KEY_NOTICE: &str = "notice:";

impl AttentionKind {
    /// 收件类：不随轮次撤回；手机推送另走收件类闸门（`mobile::push_watch`，D9）。
    pub fn is_inbox(self) -> bool {
        matches!(
            self,
            Self::TodoNew | Self::ChannelPeerPending | Self::ChannelInbound | Self::NoticePending
        )
    }
}

fn event<const N: usize>(
    kind: AttentionKind,
    thread_id: &str,
    dedupe_key: String,
    params: [(&str, String); N],
) -> AttentionEvent {
    AttentionEvent {
        kind,
        thread_id: thread_id.to_owned(),
        stream_id: String::new(),
        need_id: None,
        title_hint: None,
        body_params: params
            .into_iter()
            .map(|(key, value)| (key.to_owned(), value))
            .collect::<BTreeMap<_, _>>(),
        dedupe_key,
    }
}

/// 新待办：这一批新出现 `count` 条，后三项是最新那条的 id、来源（来源不一时传空串）和标题。
pub(crate) fn todo_new(count: usize, intake_id: &str, source: &str, title: &str) -> AttentionEvent {
    event(
        AttentionKind::TodoNew,
        "",
        format!("{KEY_TODO_NEW}{intake_id}"),
        [
            (PARAM_COUNT, count.to_string()),
            (PARAM_INTAKE_ID, intake_id.to_owned()),
            (PARAM_SOURCE, source.to_owned()),
            (
                PARAM_TITLE,
                title.chars().take(PARAM_TEXT_MAX_CHARS).collect(),
            ),
        ],
    )
}

/// 渠道里名单外的会话第一次来敲门。
pub(crate) fn channel_peer_pending(
    account_id: &str,
    provider: &str,
    peer_id: &str,
    peer_display: &str,
) -> AttentionEvent {
    event(
        AttentionKind::ChannelPeerPending,
        "",
        format!("{KEY_CHANNEL_PEER}{provider}:{peer_id}"),
        [
            (PARAM_ACCOUNT_ID, account_id.to_owned()),
            (PARAM_PROVIDER, provider.to_owned()),
            (PARAM_PEER_ID, peer_id.to_owned()),
            (PARAM_PEER_DISPLAY, peer_display.to_owned()),
        ],
    )
}

/// 渠道里一条获准的来信（`event_id` 是渠道事件 id，只用来去重）。
pub(crate) fn channel_inbound(
    thread_id: &str,
    event_id: &str,
    provider: &str,
    sender_display: &str,
    content_kind: &str,
    snippet: Option<&str>,
) -> AttentionEvent {
    event(
        AttentionKind::ChannelInbound,
        thread_id,
        format!("{KEY_CHANNEL_INBOUND}{event_id}"),
        [
            (PARAM_PROVIDER, provider.to_owned()),
            (PARAM_SENDER_DISPLAY, sender_display.to_owned()),
            (PARAM_CONTENT_KIND, content_kind.to_owned()),
            (PARAM_SNIPPET, snippet.unwrap_or_default().to_owned()),
        ],
    )
}

/// 通知中心新出现待处理的企业通知：`count` 是当前待处理总数，`notification_id` 是这次新出现的一条（只用来去重）。
/// 参数里只有件数：推送不带名字、命中词、片段（对齐稿 §7.2）。
#[cfg_attr(feature = "me", allow(dead_code))] // 同上
pub(crate) fn notice_pending(count: usize, notification_id: &str) -> AttentionEvent {
    event(
        AttentionKind::NoticePending,
        "",
        format!("{KEY_NOTICE}{notification_id}"),
        [(PARAM_COUNT, count.to_string())],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inbox_events_are_streamless_and_keyed_per_item() {
        let todo = todo_new(2, "trg_1", "agent", &"长".repeat(PARAM_TEXT_MAX_CHARS + 5));
        assert!(todo.kind.is_inbox() && todo.stream_id.is_empty() && todo.thread_id.is_empty());
        assert_eq!(todo.dedupe_key, "todo-new:trg_1");
        assert_eq!(todo.body_params[PARAM_COUNT], "2");
        assert_eq!(
            todo.body_params[PARAM_TITLE].chars().count(),
            PARAM_TEXT_MAX_CHARS
        );

        let peer = channel_peer_pending("acc-1", "lark", "oc_1", "");
        assert_eq!(peer.dedupe_key, "channel-peer:lark:oc_1");
        assert_eq!(peer.body_params[PARAM_PEER_DISPLAY], "");

        let inbound = channel_inbound("thread-1", "ev1", "lark", "张三", "image", None);
        assert_eq!(inbound.thread_id, "thread-1");
        assert_eq!(inbound.dedupe_key, "channel-inbound:ev1");
        assert_eq!(inbound.body_params[PARAM_SNIPPET], "");
        assert!(!AttentionKind::TurnCompleted.is_inbox());

        let notice = notice_pending(3, "n-9");
        assert!(notice.kind.is_inbox() && notice.thread_id.is_empty());
        assert_eq!(notice.dedupe_key, "notice:n-9");
        assert_eq!(notice.body_params.len(), 1, "only the count");
        assert_eq!(notice.body_params[PARAM_COUNT], "3");
    }
}
