//! 同事接手（Q175-D6）对外的数据形状：任务行上带出的远端派任务信息。
//! 前端类型经 specta 生成；本分支不改 `src/generated`，前端先用本地临时类型顶上。

use serde::{Deserialize, Serialize};

/// 任务与 UB 派任务的映射（`issue_colleague_task` 一行）。`role` 是本机在这条派任务里的角色
/// （`assigner` 派出方 / `assignee` 接收方）；`status` 是远端最近一次已知状态。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueColleagueInfo {
    pub share_uuid: String,
    pub request_id: String,
    pub role: String,
    pub assignee_user_uuid: String,
    pub assignee_display: String,
    pub status: String,
    pub status_at: i64,
    pub reason: Option<String>,
    pub reason_code: Option<String>,
    pub suggest_user_uuid: Option<String>,
    pub submitted_summary: Option<String>,
    /// 接收方本机点「开始做」的时间（毫秒，Q272③a）；只在本机，远端状态一变就清空。
    pub started_at: Option<i64>,
}

/// `issue_reassign` 的入参。`kind` 决定看哪些字段：
/// - `self`：其余字段忽略；
/// - `agent`：`assigneeThreadId` 为空时宿主在 `workspaceUuid` 里新开对话（项目须已登记）、记住 `modelKey`；
///   外部来源档位封顶、验收人只能本人；
/// - `colleague`：`colleagueUserUuid` 必填；`dueWire` 是前端 `dueWire.ts` 换好的 ISO 8601，宿主透传。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", default)]
pub struct IssueReassignInput {
    pub kind: Option<crate::issues::model::AssigneeKind>,
    pub assignee_thread_id: Option<String>,
    pub workspace_uuid: Option<String>,
    pub reviewer_kind: Option<crate::issues::model::ReviewerKind>,
    pub reviewer_thread_id: Option<String>,
    pub max_tier: Option<crate::issues::tier::Tier>,
    pub colleague_user_uuid: Option<String>,
    pub colleague_display: Option<String>,
    pub due_wire: Option<String>,
    pub note: Option<String>,
    /// `agent`：交给 Agent 时顺手放开外部任务的执行封顶（Q315 后续）。默认不放开；是否外部由宿主推导，
    /// 非外部或没有本人接入记录时传真值拒绝。
    #[specta(optional)]
    pub allow_exec: bool,
    /// `agent` 且宿主新开对话时，让新对话记住的模型（同 `conversation.create` 的 `model`）。
    /// 不传沿用窗口默认模型；没有新开对话却传了时拒绝。
    #[specta(optional)]
    pub model_key: Option<String>,
}

/// `issue_colleague_task_action` 的结果：本机任务（拒绝一条还没落本机的派任务时为 `None`）与 UB 回的
/// 最新状态（F8 的 `ShareTaskState`，不另起形状）。`mapping` 只有 `lookup` 带：本机映射状态
/// （none / mapped / deleted，Q242×Q261），其余动作与旧宿主不带。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueColleagueActionResult {
    pub issue: Option<crate::issues::model::IssueRecord>,
    pub task: Option<crate::collab_types::task_views::ShareTaskState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub mapping: Option<crate::issues::sync_shared::MappedState>,
}

impl IssueColleagueActionResult {
    /// 除 `lookup` 外的动作：不带映射状态。
    pub fn new(
        issue: Option<crate::issues::model::IssueRecord>,
        task: Option<crate::collab_types::task_views::ShareTaskState>,
    ) -> Self {
        Self {
            issue,
            task,
            mapping: None,
        }
    }
}

/// `issue_colleague_task_action` 的入参。`text` 是原因（拒绝、打回、取消）或交付说明（提交）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueColleagueTaskActionInput {
    pub share_uuid: String,
    pub action: super::actions::TaskAction,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub suggest_user_uuid: Option<String>,
}
