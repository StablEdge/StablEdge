//! Agent 新建待办（Q98）的数据形状。前端类型经 specta 生成（`src/generated/commands.ts`）。
//!
//! 来源对话（谁建的）与负责对话（建议派给谁）是两个字段：拒绝通知发到来源对话，
//! 负责人只是建议，本人接入时可以改。

use crate::issues::model::{text_enum, ReviewerKind};
use serde::{Deserialize, Serialize};

text_enum!(
    /// 负责人的三种选法，与新建任务对话框一致：新开对话 / 派给已有对话 / 本人自己做。
    IntakeAssignee {
        NewThread => "newThread",
        ExistingThread => "existingThread",
        SelfUser => "self",
    }
);

/// Agent 建议的待办内容与派发方式（`issue_intake_agent` 一行）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentIntakeSuggestion {
    /// 来源对话：谁建的；拒绝通知发到这里。
    pub origin_thread_id: String,
    pub origin_workspace_uuid: Option<String>,
    pub description: String,
    pub acceptance: String,
    pub priority: i32,
    pub due_at: Option<i64>,
    /// 建议的负责人；本人接入时可改。
    pub assignee: IntakeAssignee,
    /// 建议的负责对话（`existingThread` 时有值）；与来源对话不是一回事。
    pub assignee_thread_id: Option<String>,
    pub reviewer_kind: ReviewerKind,
    pub reviewer_thread_id: Option<String>,
    /// 建议同步到的平台（Q307）：待接入卡片显示「将同步到：xxx」，本人接入前可改；空为内置。
    pub sync_routes: Vec<crate::issues::sync_shared::route::IssueSyncRoute>,
}

/// Agent 新建待办的输入（来自 `/secure/issue` 的 `create` 动作，来源对话由宿主按调用方解析）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AgentTodoInput {
    pub title: String,
    pub description: String,
    pub acceptance: String,
    pub priority: Option<i32>,
    pub due_at: Option<i64>,
    pub assignee: Option<IntakeAssignee>,
    pub assignee_thread_id: Option<String>,
    pub reviewer: Option<ReviewerKind>,
    pub reviewer_thread_id: Option<String>,
    /// 同步到哪（Q307）：`builtin` 或 `平台:仓库 / 空间`；不传跟随父任务，再没有为内置。
    pub sync_to: Option<String>,
}

/// 本对话新建过、被本人拒绝的待办；Agent 据此避免重复新建。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RejectedTodo {
    pub intake_id: String,
    pub title: String,
    pub reason: String,
    pub rejected_at: i64,
}

/// `create` 的回执：进了待接入，等本人决定；附带本对话近期被拒的待办。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AgentTodoReceipt {
    pub intake_id: String,
    pub state: &'static str,
    pub origin_thread_id: String,
    pub rejected: Vec<RejectedTodo>,
}

/// 本人接入时最终确定的负责人与验收人（新开对话已由命令层建好）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentAssignment {
    pub assignee_thread_id: Option<String>,
    pub reviewer_kind: ReviewerKind,
    pub reviewer_thread_id: Option<String>,
}
