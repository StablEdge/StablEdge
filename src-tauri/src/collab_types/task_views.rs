//! 派任务（Q175 D6）读取时的两块形状，字段名照抄 `docs/messaging/api.md` §4.1.1 / §4.1.5：
//!
//! - [`ShareTaskDefinition`]：任务快照（seq 0）`content.task`——标题、描述、完成标准、截止、附言、链接。
//!   任务快照里没有 messages，宿主以前丢掉这一块，消息中心就只剩一个空框（用户 11-05 反馈 F8）。
//! - [`ShareTaskState`]：转发详情与收件箱 / 发件箱列表项上的 `task`——状态、进度、时间线。
//!
//! 一律宽松反序列化：缺字段取默认值，多余字段忽略；不是派任务的转发不带这两块，序列化时也不出现。

use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default)]
pub struct ShareTaskLink {
    pub summary: Option<String>,
    pub url: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default)]
pub struct ShareTaskDefinition {
    pub title: String,
    pub description: Option<String>,
    pub done_criteria: Option<String>,
    /// UTC ISO 8601；显示时换本地时间。
    pub due_at: Option<String>,
    pub note: Option<String>,
    pub links: Vec<ShareTaskLink>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default)]
pub struct ShareTaskProgress {
    pub done_steps: u32,
    pub total_steps: u32,
    pub summary: Option<String>,
    pub last_action_at: Option<String>,
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default)]
pub struct ShareTaskTimelineEntry {
    pub status: String,
    pub at: Option<String>,
}

/// 派发人与接收人的关系（UB 每次读取实时算；`basis` 目前只有 `executive`）。宿主只用它定「允许运行命令
/// 和联网」的默认值（[`crate::issues::assigner_relation`]），不落库。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default)]
pub struct ShareAssignerRelation {
    pub is_vertical_superior: bool,
    pub basis: Vec<String>,
}

/// 拒绝时建议的人（UB v0.1.269 起）。`display_name` 每次读取实时取，用户不存在时为空串。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default)]
pub struct ShareTaskSuggestUser {
    pub user_uuid: String,
    pub display_name: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default)]
pub struct ShareTaskState {
    pub request_id: String,
    pub status: String,
    pub status_at: Option<String>,
    pub status_by_user_uuid: Option<String>,
    pub reason: Option<String>,
    pub reason_code: Option<String>,
    pub suggest_user_uuid: Option<String>,
    /// 建议人的 uuid + 名字（UB v0.1.269 起）；旧版 UB 不带，前端退回只认 `suggest_user_uuid`。
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub suggest_user: Option<ShareTaskSuggestUser>,
    pub submitted_summary: Option<String>,
    pub progress: Option<ShareTaskProgress>,
    pub last_nudged_at: Option<String>,
    pub timeline: Vec<ShareTaskTimelineEntry>,
    /// 旧版 UB 不带；没带按「不是上级」处理。
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub assigner_relation: Option<ShareAssignerRelation>,
}
