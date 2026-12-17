//! 收件类提醒的系统通知（纯终端宿主；事件见 `host::attention_inbox`）。文案键、合并组照系统通知方案
//! §13、§14，与图形版前端同一套：
//!
//! - 新待办：纯信息，tag `todo-new`；Agent 来的标题「Agent 新建了 N 条待办」，别的来源「N 条新待办」
//!   （来源名在 `pages` 语言包里，终端没有嵌）；一条时正文是标题、目标 `issues-pending:<id>`，多条时正文
//!   「最新：…」、目标 `issues-pending:`；
//! - 渠道新会话等批准：待处理，tag 与目标都是 `channel-peer:<provider>:<peer_id>`；
//! - 渠道来信：纯信息，tag `channel:<thread_id>`，目标是那个对话；标题「飞书 · 张三」，正文是文字摘要或
//!   「[图片]」「[文件]」「[消息]」；
//! - 企业通知待处理（Q-314）：见 [`super::triggers_notice`]。
//!
//! 合并（方案 §4、D7）：同组上一条在 [`GROUP_THROTTLE`] 内时件数累计（[`Tally`]），同 tag 原地替换成
//! 「N 条新待办」「张三 发来 N 条消息」，正文是最新一条；同组 60 秒内只出一次横幅由闸门（`policy`）管。
//! 终端宿主不知道用户看没看，只按时间算；图形版由前端按「未看件数」算。桥上的 `count` 是这一条的增量。

use std::collections::{BTreeMap, VecDeque};
use std::time::Instant;

use super::policy::GROUP_THROTTLE;
use super::request::{
    DesktopNotifyKind, DesktopNotifyTarget, NotifyRequest, NotifyTopic, SINGLE_COUNT,
};
use super::text;
use crate::host::attention::{AttentionEvent, AttentionKind};
use crate::host::attention_inbox as inbox;
use crate::issues::intake::types::IntakeSource;

const TITLE_TODO_AGENT: &str = "chat:osNotify.todoNew.agent";
const TITLE_TODO_MIXED: &str = "chat:osNotify.todoNew.mixed";
const BODY_TODO_LATEST: &str = "chat:osNotify.todoNew.latest";
const TITLE_PEER: &str = "chat:osNotify.channelPeer.title";
const BODY_PEER: &str = "chat:osNotify.channelPeer.body";
const TITLE_INBOUND: &str = "chat:osNotify.channelInbound.one";
const TITLE_INBOUND_MANY: &str = "chat:osNotify.channelInbound.many";
const BODY_IMAGE: &str = "chat:osNotify.channelInbound.image";
const BODY_FILE: &str = "chat:osNotify.channelInbound.file";
const BODY_OTHER: &str = "chat:osNotify.channelInbound.other";
const UNKNOWN_CONTACT: &str = "chat:osNotify.unknownContact";
/// 渠道显示名的键前缀（后接 slug）；没有这个键时直接用 slug。
const PROVIDER_NAME_PREFIX: &str = "kb:channel.providerName.";

/// 文案里的插值名。
const TEMPLATE_COUNT: &str = "count";
const TEMPLATE_TITLE: &str = "title";
const TEMPLATE_PROVIDER: &str = "provider";
const TEMPLATE_PEER: &str = "peer";
const TEMPLATE_SENDER: &str = "sender";

/// 合并组 tag 与点击目标。
pub(super) const TAG_TODO_NEW: &str = "todo-new";
const TARGET_PENDING_PREFIX: &str = "issues-pending:";
const TAG_CHANNEL_PREFIX: &str = "channel:";
const TAG_CHANNEL_PEER_PREFIX: &str = "channel-peer:";
/// 记着件数的合并组数（超出丢最早的）。
const TRACKED_GROUPS_MAX: usize = 256;
/// 合并组里来源不止一种时的来源标记（同 `notify_new` 的混合来源）。
const MIXED_SOURCE: &str = "";

/// 一个合并组到这一条为止的累计。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Group {
    pub total: u32,
    /// 组里各条都是同一来源时是它，否则 [`MIXED_SOURCE`]。
    pub source: String,
}

/// 各合并组的累计件数：同 tag 上一条在 [`GROUP_THROTTLE`] 内就接着数，否则从这一条重数。
#[derive(Debug, Default)]
pub(super) struct Tally {
    groups: VecDeque<(String, Group, Instant)>,
}

impl Tally {
    /// 记一条（`increment` 件、来源 `source`），返回组里的累计。
    pub(super) fn add(&mut self, tag: &str, increment: u32, source: &str, now: Instant) -> Group {
        let carried = self
            .groups
            .iter()
            .position(|(seen, _, _)| seen == tag)
            .and_then(|index| self.groups.remove(index))
            .filter(|(_, _, at)| now.saturating_duration_since(*at) < GROUP_THROTTLE)
            .map(|(_, group, _)| group);
        let group = match carried {
            Some(carried) => Group {
                total: carried.total.saturating_add(increment),
                source: if carried.source == source {
                    carried.source
                } else {
                    MIXED_SOURCE.to_owned()
                },
            },
            None => Group {
                total: increment,
                source: source.to_owned(),
            },
        };
        if self.groups.len() >= TRACKED_GROUPS_MAX {
            self.groups.pop_front();
        }
        self.groups.push_back((tag.to_owned(), group.clone(), now));
        group
    }
}

fn param<'a>(event: &'a AttentionEvent, key: &str) -> &'a str {
    event.body_params.get(key).map_or("", String::as_str)
}

/// 显示名：空串时「未知联系人」。
fn display_or_unknown(locale: &str, display: &str) -> String {
    if display.trim().is_empty() {
        text::render(locale, UNKNOWN_CONTACT, &BTreeMap::new())
    } else {
        display.to_owned()
    }
}

fn provider_name(locale: &str, slug: &str) -> String {
    let key = format!("{PROVIDER_NAME_PREFIX}{slug}");
    let name = text::render(locale, &key, &BTreeMap::new());
    if name == key {
        slug.to_owned()
    } else {
        name
    }
}

fn base(event: &AttentionEvent, kind: DesktopNotifyKind, tag: String) -> NotifyRequest {
    NotifyRequest {
        dedupe_key: Some(event.dedupe_key.clone()),
        // 同图形版：纯信息只在用户不在看时提醒（宿主判断不了，交给客户端）。
        background_only: kind == DesktopNotifyKind::Info,
        kind,
        tag: Some(tag),
        topic: Some(match event.kind {
            AttentionKind::TodoNew => NotifyTopic::Todo,
            _ => NotifyTopic::Message,
        }),
        ..Default::default()
    }
}

fn todo_new(
    event: &AttentionEvent,
    locale: &str,
    tally: &mut Tally,
    now: Instant,
) -> NotifyRequest {
    let increment = param(event, inbox::PARAM_COUNT)
        .parse::<u32>()
        .unwrap_or(SINGLE_COUNT)
        .max(SINGLE_COUNT);
    let group = tally.add(
        TAG_TODO_NEW,
        increment,
        param(event, inbox::PARAM_SOURCE),
        now,
    );
    let latest = param(event, inbox::PARAM_TITLE).to_owned();
    let many = group.total > SINGLE_COUNT;
    let title_key = if group.source == IntakeSource::Agent.as_str() {
        TITLE_TODO_AGENT
    } else {
        TITLE_TODO_MIXED
    };
    let params = BTreeMap::from([
        (TEMPLATE_COUNT.to_owned(), group.total.to_string()),
        (TEMPLATE_TITLE.to_owned(), latest.clone()),
    ]);
    let (body, body_key) = if many {
        (
            text::render(locale, BODY_TODO_LATEST, &params),
            Some(BODY_TODO_LATEST),
        )
    } else {
        (latest, None)
    };
    let id = if many {
        TARGET_PENDING_PREFIX.to_owned()
    } else {
        format!(
            "{TARGET_PENDING_PREFIX}{}",
            param(event, inbox::PARAM_INTAKE_ID)
        )
    };
    NotifyRequest {
        title: text::render(locale, title_key, &params),
        body,
        target: Some(DesktopNotifyTarget::Conversation { id }),
        title_key: Some(title_key.to_owned()),
        body_key: body_key.map(str::to_owned),
        params,
        count: Some(increment),
        ..base(event, DesktopNotifyKind::Info, TAG_TODO_NEW.to_owned())
    }
}

fn channel_peer(event: &AttentionEvent, locale: &str) -> NotifyRequest {
    let slug = param(event, inbox::PARAM_PROVIDER);
    let tag = format!(
        "{TAG_CHANNEL_PEER_PREFIX}{slug}:{}",
        param(event, inbox::PARAM_PEER_ID)
    );
    let params = BTreeMap::from([
        (TEMPLATE_PROVIDER.to_owned(), provider_name(locale, slug)),
        (
            TEMPLATE_PEER.to_owned(),
            display_or_unknown(locale, param(event, inbox::PARAM_PEER_DISPLAY)),
        ),
    ]);
    NotifyRequest {
        title: text::render(locale, TITLE_PEER, &params),
        body: text::render(locale, BODY_PEER, &params),
        target: Some(DesktopNotifyTarget::Conversation { id: tag.clone() }),
        title_key: Some(TITLE_PEER.to_owned()),
        body_key: Some(BODY_PEER.to_owned()),
        params,
        ..base(event, DesktopNotifyKind::ActionRequired, tag)
    }
}

fn channel_inbound(
    event: &AttentionEvent,
    locale: &str,
    tally: &mut Tally,
    now: Instant,
) -> NotifyRequest {
    let tag = format!("{TAG_CHANNEL_PREFIX}{}", event.thread_id);
    let total = tally.add(&tag, SINGLE_COUNT, MIXED_SOURCE, now).total;
    let mut params = BTreeMap::from([
        (
            TEMPLATE_PROVIDER.to_owned(),
            provider_name(locale, param(event, inbox::PARAM_PROVIDER)),
        ),
        (
            TEMPLATE_SENDER.to_owned(),
            display_or_unknown(locale, param(event, inbox::PARAM_SENDER_DISPLAY)),
        ),
    ]);
    let body_key = match param(event, inbox::PARAM_CONTENT_KIND) {
        inbox::CONTENT_TEXT => None,
        inbox::CONTENT_IMAGE => Some(BODY_IMAGE),
        inbox::CONTENT_FILE => Some(BODY_FILE),
        _ => Some(BODY_OTHER),
    };
    let body = match body_key {
        Some(key) => text::render(locale, key, &params),
        None => param(event, inbox::PARAM_SNIPPET).to_owned(),
    };
    let title_key = if total > SINGLE_COUNT {
        params.insert(TEMPLATE_COUNT.to_owned(), total.to_string());
        TITLE_INBOUND_MANY
    } else {
        TITLE_INBOUND
    };
    NotifyRequest {
        title: text::render(locale, title_key, &params),
        body,
        target: Some(DesktopNotifyTarget::Thread {
            thread_id: event.thread_id.clone(),
            segment_id: None,
        }),
        title_key: Some(title_key.to_owned()),
        body_key: body_key.map(str::to_owned),
        params,
        ..base(event, DesktopNotifyKind::Info, tag)
    }
}

/// 收件类事件对应的通知（`tally` 记着各合并组的件数）；不是收件类时 `None`（交给 `triggers::request_for`）。
pub(super) fn request_for(
    event: &AttentionEvent,
    locale: &str,
    tally: &mut Tally,
    now: Instant,
) -> Option<NotifyRequest> {
    Some(match event.kind {
        AttentionKind::TodoNew => todo_new(event, locale, tally, now),
        AttentionKind::ChannelPeerPending => channel_peer(event, locale),
        AttentionKind::ChannelInbound => channel_inbound(event, locale, tally, now),
        AttentionKind::NoticePending => super::triggers_notice::notice_pending(event, locale),
        _ => return None,
    })
}

#[cfg(test)]
#[path = "triggers_inbox_tests.rs"]
mod tests;
