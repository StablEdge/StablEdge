//! 角色与团队的数据形状。前端类型由这里经 specta 生成（`src/generated/commands.ts`）。

use serde::{Deserialize, Serialize};

/// 能力档位，由角色自己决定。只读 < 可操作。
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, specta::Type,
)]
#[serde(rename_all = "lowercase")]
pub enum TeamCapability {
    Readonly,
    Operable,
}

impl TeamCapability {
    pub const ALL: [TeamCapability; 2] = [TeamCapability::Readonly, TeamCapability::Operable];

    pub fn as_str(self) -> &'static str {
        match self {
            TeamCapability::Readonly => "readonly",
            TeamCapability::Operable => "operable",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|capability| capability.as_str() == raw)
    }
}

/// 角色外观：四个部件 id。宿主只存不认，不认识的 id 由前端回落默认部件。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TeamRoleAppearance {
    pub shape: String,
    pub color: String,
    pub eyes: String,
    pub mouth: String,
}

/// 新建或修改角色。`id` 为空表示新建，由宿主分配。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TeamRoleInput {
    pub id: Option<String>,
    pub name: String,
    pub description: String,
    pub capability: TeamCapability,
    /// `None` 表示跟随子代理模型槽位。
    pub model: Option<String>,
    pub tools: Vec<String>,
    /// 只是角色层正文；约束层与安全边界由能力档位决定，不在这里。
    pub role_prompt: String,
    pub appearance: TeamRoleAppearance,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TeamRoleRecord {
    pub id: String,
    pub name: String,
    pub description: String,
    pub capability: TeamCapability,
    pub model: Option<String>,
    pub tools: Vec<String>,
    pub role_prompt: String,
    pub appearance: TeamRoleAppearance,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TeamLimits {
    pub budget_tokens: i64,
}

/// 新建或修改团队。`id` 为空表示新建，由宿主分配。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TeamInput {
    pub id: Option<String>,
    pub name: String,
    pub description: String,
    pub lead_role_id: String,
    /// 成员按这个顺序排工位。
    pub member_role_ids: Vec<String>,
    pub limits: TeamLimits,
    pub allow_recruit: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TeamRecord {
    pub id: String,
    pub name: String,
    pub description: String,
    pub lead_role_id: String,
    pub member_role_ids: Vec<String>,
    pub limits: TeamLimits,
    pub allow_recruit: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

/// 一条办公室对话属于哪个团队。对话本身是隐藏 thread，不进对话页侧栏。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TeamConversationRecord {
    pub thread_id: String,
    pub team_id: String,
    pub created_at: i64,
}

/// 办公室列表的一项：归属来自 `team.db`，标题与更新时间来自 `user.db` 里的隐藏 thread。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TeamConversationInfo {
    pub thread_id: String,
    pub team_id: String,
    pub created_at: i64,
    pub title: String,
    pub updated_at: i64,
    /// 办公室当前的项目；`None` 表示不绑定项目。
    pub workspace_uuid: Option<String>,
}

/// 删角色的结果：还有团队在用时不删，带回这些团队的名字。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TeamRoleDeleteOutcome {
    pub deleted: bool,
    pub blocking_teams: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TeamCapabilityTools {
    pub capability: TeamCapability,
    pub tools: Vec<String>,
}

/// 界面需要知道的上限与档位工具集，宿主是唯一来源。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TeamPolicy {
    pub max_people: u32,
    pub max_members: u32,
    pub min_members: u32,
    pub name_max_chars: u32,
    pub description_max_chars: u32,
    pub role_prompt_max_chars: u32,
    pub budget_tokens_min: i64,
    pub budget_tokens_max: i64,
    pub capability_tools: Vec<TeamCapabilityTools>,
}
