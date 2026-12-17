//! 一条系统通知的内容与投递结果（图形版命令与纯终端宿主共用的形状）。
//!
//! [`DesktopNotifyTarget`] / [`DesktopNotifyKind`] 是跨进程契约（前端 `DESKTOP_NOTIFY_KIND` 取同值，
//! 由 `commands::desktop_notification` 原样再导出给 specta）；[`NotifyRequest`] 在图形版请求的字段
//! 之外多带语言键与参数，终端桥据此让客户端按自己的语言重渲染。

use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::BTreeMap;

/// `category` 的线上值（同 [`DesktopNotifyKind`] 的 serde 名）。
pub(crate) const CATEGORY_ACTION_REQUIRED: &str = "action_required";
pub(crate) const CATEGORY_INFO: &str = "info";
/// 没带件数的通知算一件。
pub(crate) const SINGLE_COUNT: u32 = 1;

/// 点击通知后前端应当展示的目标。`kind` 作 tag，便于以后加任务 / 产物等目标。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DesktopNotifyTarget {
    /// 切到某个对话标签页（任务完成、待确认 / 提问 / 方案确认、产物就绪）。
    Thread {
        thread_id: String,
        /// 切过去后滚到的锚点（段 id / `plan:<plan_id>`）；只透传给前端，不参与 toast 身份。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[specta(optional)]
        segment_id: Option<String>,
    },
    /// 定位到消息面板里的某个会话（同事转发等，总方案 9.2 的统一 target）。
    /// `id` 带来源前缀（如 `colleague:<share_uuid>`），宿主只当不透明字符串用于分组和回传，
    /// 不解析前缀；不对应 user.db 里的对话，归属窗口取发起窗口。
    Conversation { id: String },
}

/// 通知分类（跨进程契约，前端 `DESKTOP_NOTIFY_KIND` 取同值）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum DesktopNotifyKind {
    /// 等用户处理（审批、提问、方案确认）：Windows 上常驻，带「查看」「关闭」按钮。
    ActionRequired,
    /// 纯信息（任务完成、产物就绪、CI 结果）：显示较长时间后自动收起。
    #[default]
    Info,
}

impl DesktopNotifyKind {
    /// 桥事件 `notify.category` 的值。
    pub(crate) fn category(self) -> &'static str {
        match self {
            Self::ActionRequired => CATEGORY_ACTION_REQUIRED,
            Self::Info => CATEGORY_INFO,
        }
    }
}

/// 通知主题：设置里按它分开关（`notify.cat.<主题>`），桥事件 `notify.topic` 取同值。
/// 跨进程契约（前端取同值）；不叫 category：那个名字在桥事件里已经指 [`DesktopNotifyKind`]。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum NotifyTopic {
    /// 对话进展（一轮完成、失败）。
    Conversation,
    /// 需要你处理（批准、回答、方案确认、渠道待批准等）。
    Action,
    /// 待办（新待办、派活、派出任务的状态）。
    Todo,
    /// 消息（同事、IM 渠道）。
    Message,
    /// 定时与任务（定时轮、工作流、CI、产物）。
    Task,
}

impl NotifyTopic {
    /// 全部主题（设置键、测试逐一遍历）。
    pub(crate) const ALL: [Self; 5] = [
        Self::Conversation,
        Self::Action,
        Self::Todo,
        Self::Message,
        Self::Task,
    ];

    /// serde 名（桥事件、设置键后缀）。
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Conversation => "conversation",
            Self::Action => "action",
            Self::Todo => "todo",
            Self::Message => "message",
            Self::Task => "task",
        }
    }

    /// 调用方没带主题时按分类推：待处理算 action，纯信息算 conversation。
    pub(crate) fn inferred(kind: DesktopNotifyKind) -> Self {
        match kind {
            DesktopNotifyKind::ActionRequired => Self::Action,
            DesktopNotifyKind::Info => Self::Conversation,
        }
    }
}

/// 一条要发的通知。前十个字段与图形版 `DesktopNotifyRequest` 一一对应（语义见那里）；
/// `title_key` / `body_key` / `params` 是宿主侧触发时的语言键（`ns:key`）与插值参数，
/// `title` / `body` 是按宿主界面语言渲染好的文字。图形版转过来时三者为空。
/// `quiet` / `silent` 只由闸门（`notify::policy`）设，调用方不填。`count` 是这一条新增的件数（终端桥
/// `notify.count`），不受隐私改写影响。
#[derive(Debug, Clone, Default)]
pub(crate) struct NotifyRequest {
    pub title: String,
    pub body: String,
    pub target: Option<DesktopNotifyTarget>,
    pub dedupe_key: Option<String>,
    /// 纯终端宿主不知道用户在不在看终端，只记日志；由客户端自己决定（见 `docs/桥协议.md`）。
    pub background_only: bool,
    pub kind: DesktopNotifyKind,
    pub tag: Option<String>,
    pub view_label: Option<String>,
    pub dismiss_label: Option<String>,
    /// 主题；不带时按 `kind` 推（[`NotifyRequest::topic`]）。
    pub topic: Option<NotifyTopic>,
    pub title_key: Option<String>,
    pub body_key: Option<String>,
    pub params: BTreeMap<String, String>,
    /// 只进通知中心、不弹横幅、不响（节流窗口内的更新、免打扰时段里的待处理）。
    pub quiet: bool,
    /// 静音（提示音关了，或 `quiet`）。
    pub silent: bool,
    /// 这一条新增的件数；不带算 [`SINGLE_COUNT`]（[`NotifyRequest::count`]）。
    pub count: Option<u32>,
}

impl NotifyRequest {
    /// 通知在通知中心里的标识：显式 tag（非空白）优先，否则用去重键（同图形版 toast 的口径）。
    pub(crate) fn effective_tag(&self) -> Option<&str> {
        self.tag
            .as_deref()
            .filter(|tag| !tag.trim().is_empty())
            .or(self.dedupe_key.as_deref())
    }

    /// 实际主题：显式带了就用，否则按分类推。
    pub(crate) fn topic(&self) -> NotifyTopic {
        self.topic
            .unwrap_or_else(|| NotifyTopic::inferred(self.kind))
    }

    /// 新增件数，至少一件。
    pub(crate) fn count(&self) -> u32 {
        self.count.unwrap_or(SINGLE_COUNT).max(SINGLE_COUNT)
    }

    /// 目标是对话时的对话 id。
    pub(crate) fn thread_id(&self) -> Option<&str> {
        match self.target.as_ref()? {
            DesktopNotifyTarget::Thread { thread_id, .. } => Some(thread_id),
            DesktopNotifyTarget::Conversation { .. } => None,
        }
    }
}

/// 投递结果：系统通知有没有弹出来、是不是被去重吞掉了。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct NotifyOutcome {
    /// 系统通知（Windows toast / Linux D-Bus）已交给系统。为 false 时终端桥让客户端自己响铃。
    pub os_delivered: bool,
    /// 同一去重键在 TTL 内已发过，这次什么都没做。
    pub deduped: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn effective_tag_prefers_a_non_blank_tag_then_the_dedupe_key() {
        let mut request = NotifyRequest {
            tag: Some("approval:a1".into()),
            dedupe_key: Some("t1:stream-done:s1".into()),
            ..Default::default()
        };
        assert_eq!(request.effective_tag(), Some("approval:a1"));
        request.tag = Some("  ".into());
        assert_eq!(request.effective_tag(), Some("t1:stream-done:s1"));
        request.dedupe_key = None;
        assert_eq!(request.effective_tag(), None);
    }

    #[test]
    fn topic_names_match_serde_and_default_by_kind() {
        for topic in NotifyTopic::ALL {
            assert_eq!(serde_json::to_value(topic).unwrap(), topic.as_str());
        }
        let mut request = NotifyRequest {
            kind: DesktopNotifyKind::ActionRequired,
            ..Default::default()
        };
        assert_eq!(request.topic(), NotifyTopic::Action);
        request.kind = DesktopNotifyKind::Info;
        assert_eq!(request.topic(), NotifyTopic::Conversation);
        request.topic = Some(NotifyTopic::Todo);
        assert_eq!(request.topic(), NotifyTopic::Todo);
    }

    #[test]
    fn count_is_at_least_one_and_thread_id_only_for_thread_targets() {
        let mut request = NotifyRequest::default();
        assert_eq!(request.count(), SINGLE_COUNT);
        request.count = Some(0);
        assert_eq!(request.count(), SINGLE_COUNT);
        request.count = Some(4);
        assert_eq!(request.count(), 4);
        assert_eq!(request.thread_id(), None);
        request.target = Some(DesktopNotifyTarget::Conversation {
            id: "issues-pending:".into(),
        });
        assert_eq!(request.thread_id(), None);
        request.target = Some(DesktopNotifyTarget::Thread {
            thread_id: "thread-1".into(),
            segment_id: None,
        });
        assert_eq!(request.thread_id(), Some("thread-1"));
    }

    #[test]
    fn category_matches_the_serde_name() {
        for kind in [DesktopNotifyKind::ActionRequired, DesktopNotifyKind::Info] {
            assert_eq!(serde_json::to_value(kind).unwrap(), kind.category());
        }
    }
}
