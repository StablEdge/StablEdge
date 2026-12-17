//! 任务的数据形状。前端类型由这里经 specta 生成（`src/generated/commands.ts`）。
//!
//! 存储层只有 open / ended 两态；界面上「在等谁」的细分状态由 [`super::derive`] 的纯函数算出，
//! 不落库，免得两份状态互相打架。

use super::tier::Tier;
use serde::{Deserialize, Serialize};

macro_rules! text_enum {
    ($(#[$meta:meta])* $name:ident { $($(#[$vmeta:meta])* $variant:ident => $text:literal),+ $(,)? }) => {
        $(#[$meta])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
        // 线上与库里用同一个字符串，免得 `SelfUser` 之类的变体名与存储值对不上。
        pub enum $name { $($(#[$vmeta])* #[serde(rename = $text)] $variant),+ }

        // 宏给每个枚举生成同一组方法，个别枚举用不到其中一些（如派生状态从不从库里解析）。
        #[allow(dead_code)]
        impl $name {
            pub const ALL: &'static [$name] = &[$($name::$variant),+];

            pub fn as_str(self) -> &'static str {
                match self { $($name::$variant => $text),+ }
            }

            pub fn parse(raw: &str) -> Option<Self> {
                Self::ALL.iter().copied().find(|item| item.as_str() == raw)
            }
        }
    };
}
// 外部准入（`intake`）的枚举用同一套线上 / 库内字符串约定。
pub(crate) use text_enum;

/// 来源枚举（0.4.7 P1）：内置来源是固定变体，平台规格表里的外部平台落 `External`。
///
/// - 线上与库里仍是同一个字符串（`as_str`），内置来源的字符串不变；
/// - `ALL` 只含内置来源（外部平台见 `platform::external_ids`）；
/// - `parse` 先认内置，再认表里的外部行，表里没有的字符串不是来源（失败即关闭）；
/// - 前端类型是 `string`：枚举带载荷后 specta 派生不出字符串联合，用一个只给 specta 看的
///   透明影子结构（`remote`）导出同名类型；前端按表查（`src/generated/platformSpec.ts`）并兜底。
macro_rules! source_enum {
    ($(#[$meta:meta])* $name:ident as $ts:tt via $shadow:ident {
        $($(#[$vmeta:meta])* $variant:ident => $text:literal),+ $(,)?
    }) => {
        $(#[$meta])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        pub enum $name {
            $($(#[$vmeta])* $variant,)+
            /// 平台规格表里的外部平台（非内置行）。
            External($crate::issues::platform::SourceId),
        }

        #[allow(dead_code)]
        impl $name {
            /// 只含内置来源。
            pub const ALL: &'static [$name] = &[$($name::$variant),+];

            pub fn as_str(self) -> &'static str {
                match self {
                    $($name::$variant => $text,)+
                    $name::External(id) => id.as_str(),
                }
            }

            /// 只认内置来源。
            pub fn parse_builtin(raw: &str) -> Option<Self> {
                Self::ALL.iter().copied().find(|item| item.as_str() == raw)
            }

            /// 先认内置，再认平台规格表里的外部行。
            pub fn parse(raw: &str) -> Option<Self> {
                Self::parse_builtin(raw).or_else(|| {
                    $crate::issues::platform::SourceId::parse(raw).map($name::External)
                })
            }

            /// 外部平台的 id；内置来源为 `None`。
            pub fn external(self) -> Option<$crate::issues::platform::SourceId> {
                match self {
                    $name::External(id) => Some(id),
                    _ => None,
                }
            }

            /// 这个来源在平台规格表里的行；本机来源（手动、Agent、团队、同事等）为 `None`。
            pub fn platform_spec(self) -> Option<&'static $crate::issues::platform::PlatformSpec> {
                $crate::issues::platform::spec_of(self.as_str())
            }
        }

        impl ::serde::Serialize for $name {
            fn serialize<S: ::serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.serialize_str(self.as_str())
            }
        }

        impl<'de> ::serde::Deserialize<'de> for $name {
            fn deserialize<D: ::serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                let raw = <String as ::serde::Deserialize>::deserialize(deserializer)?;
                $name::parse(&raw).ok_or_else(|| {
                    <D::Error as ::serde::de::Error>::custom(format!("未知来源 `{raw}`"))
                })
            }
        }

        $(#[$meta])*
        #[derive(specta::Type)]
        #[specta(remote = $name, rename = $ts, transparent)]
        #[allow(dead_code)]
        struct $shadow(String);
    };
}
pub(crate) use source_enum;

text_enum!(
    /// 存储层的两态。
    Phase { Open => "open", Ended => "ended" }
);
text_enum!(
    /// 结束时的结论。
    Outcome {
        Completed => "completed",
        Merged => "merged",
        Closed => "closed",
        Dropped => "dropped",
        Cancelled => "cancelled",
    }
);
text_enum!(
    /// 负责人：本人自己做、交给一个 Agent 会话，或派给团队里的同事（Q175-D6，经 UB 派任务）。
    AssigneeKind { SelfUser => "self", Agent => "agent", Colleague => "colleague" }
);
text_enum!(
    /// 验收人：本人，或另一个 Agent 会话（不能是执行者）。
    ReviewerKind { Human => "human", Agent => "agent" }
);
text_enum!(
    /// 执行会话最近一次上报的进展。
    Activity {
        Queued => "queued",
        Running => "running",
        Idle => "idle",
        Blocked => "blocked",
        Failed => "failed",
        Submitted => "submitted",
    }
);
text_enum!(
    /// 关联对象的种类。
    LinkKind {
        Thread => "thread",
        Branch => "branch",
        Commit => "commit",
        Pr => "pr",
        // 由系统提醒转来：值为 `ISSUE_REMINDER_LINK_PREFIX` + 提醒 id，同一提醒只能转一次。
        Reminder => "reminder",
        // 外部来源接入（41-3）：值为来源里的链接。
        External => "external",
        // 本人填的网页链接（Q175-D6）：只有它会随派任务发给同事，且须是 https。
        Url => "url",
    }
);
source_enum!(
    /// 任务从哪里建的。内置来源之外是平台规格表里的外部平台 id（0.4.7，见 `platformSpec.ts`）。
    IssueSource as "IssueSource" via IssueSourceSpecta {
        Manual => "manual",
        // 对话里选中文字后建的。
        Selection => "selection",
        // 系统提醒栏「转成任务」。
        SystemReminder => "system_reminder",
        // 外部准入（41-3）接入的：GitHub、飞书、团队指派、飞书项目工作项、同事转发。
        Github => "github",
        Feishu => "feishu",
        Team => "team",
        FeishuProject => "feishu_project",
        // 对话里的 Agent 新建、本人在待接入里接入的（Q98）。
        Agent => "agent",
        Colleague => "colleague",
    }
);
text_enum!(
    /// 任务类型（Q175）。可空：不按来源推导，老数据不回填；研判只认这五个值（sidecar
    /// `ISSUE_TYPE_KEYS` 同值），其他值存空。
    IssueType {
        Office => "office",
        Meeting => "meeting",
        Research => "research",
        Code => "code",
        Finance => "finance",
    }
);
text_enum!(
    /// 投递队列的消息种类。
    DeliveryKind {
        Initial => "initial",
        Supplement => "supplement",
        Resume => "resume",
        PolicyChanged => "policy_changed",
        ReviewRejected => "review_rejected",
        ReviewRequest => "review_request",
    }
);
text_enum!(
    /// 派生状态，自上而下命中第一条即返回（见 `derive::derive_status`）。
    IssueStatus {
        DeliveryFailed => "delivery_failed",
        AwaitingAnswer => "awaiting_answer",
        AwaitingReview => "awaiting_review",
        Stuck => "stuck",
        AwaitingAgentReview => "awaiting_agent_review",
        Queued => "queued",
        Running => "running",
        Idle => "idle",
        Ended => "ended",
    }
);

impl IssueStatus {
    /// 收件箱只列「需要我处理」的四类。
    pub fn needs_me(self) -> bool {
        matches!(
            self,
            IssueStatus::DeliveryFailed
                | IssueStatus::AwaitingAnswer
                | IssueStatus::AwaitingReview
                | IssueStatus::Stuck
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueLink {
    pub kind: LinkKind,
    pub value: String,
    /// 关联的对话被删掉后标记为已删除，任务本身保留。
    pub deleted: bool,
}

/// 新建任务。负责人是 Agent 时 `assigneeThreadId` 为空表示由宿主新开一条对话。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueCreateInput {
    pub title: String,
    pub description: String,
    pub acceptance: String,
    pub priority: i32,
    pub due_at: Option<i64>,
    pub assignee_kind: AssigneeKind,
    pub assignee_thread_id: Option<String>,
    /// 新开对话时绑定的项目。
    pub workspace_uuid: Option<String>,
    /// `None` 取全局默认（本人验收）。
    pub reviewer_kind: Option<ReviewerKind>,
    pub reviewer_thread_id: Option<String>,
    /// 授权上限；`None` 取本人派发的默认档位。
    pub max_tier: Option<Tier>,
    /// 验收通过后是否要合并（档位不够时转「等我审」）。
    pub merge_on_accept: bool,
    pub links: Vec<IssueLink>,
    /// 来源；`None` 记为手动新建。
    #[serde(default)]
    pub source: Option<IssueSource>,
    /// 任务类型；不选为空。
    #[serde(default, rename = "type")]
    pub issue_type: Option<IssueType>,
    /// 同步到哪些平台（Q307）；空 = 内置、不外发。界面先只放单选。
    #[serde(default)]
    pub sync_routes: Vec<crate::issues::sync_shared::route::IssueSyncRoute>,
    /// 宿主新开对话时让它记住的模型；不传用窗口默认。只在新开对话时有效，不入任务库。
    #[specta(optional)]
    pub model_key: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueRecord {
    pub id: String,
    pub title: String,
    pub description: String,
    pub acceptance: String,
    pub priority: i32,
    pub due_at: Option<i64>,
    pub source: String,
    /// 任务类型；没选、老数据为空（界面显示「—」）。
    #[serde(rename = "type")]
    pub issue_type: Option<IssueType>,
    /// 来源原处的链接（GitHub issue URL、飞书消息链接、同事转发深链）；读时从接入记录或
    /// `external` 关联推导，手动新建、Agent 来源没有时为 `None`。
    pub source_link: Option<String>,
    /// 从待接入转来时对应的接入记录 id；不是从待接入来的为 `None`。
    pub intake_id: Option<String>,
    /// 本人派发过（历史里有本人的 `dispatched`）；「我派出去的」按它判断。读时推导。
    pub dispatched_by_self: bool,
    pub assignee_kind: AssigneeKind,
    pub assignee_thread_id: Option<String>,
    pub reviewer_kind: ReviewerKind,
    pub reviewer_thread_id: Option<String>,
    pub merge_on_accept: bool,
    pub phase: Phase,
    pub activity: Activity,
    pub activity_at: i64,
    pub reply_at: Option<i64>,
    pub question: Option<String>,
    pub escalation_tier: Option<Tier>,
    pub escalation_detail: Option<String>,
    pub host_restarted: bool,
    pub stopped: bool,
    pub ended_by: Option<String>,
    pub outcome: Option<Outcome>,
    pub end_reason: Option<String>,
    pub ended_at: Option<i64>,
    pub delivered_seq: i64,
    pub created_at: i64,
    pub updated_at: i64,
    /// 派生状态，读出时由宿主算好。
    pub status: IssueStatus,
    /// 派给同事或同事派来的任务（Q175-D6）：远端派任务的映射；其余为 `None`。读时推导。
    pub colleague: Option<super::colleague::model::IssueColleagueInfo>,
    /// 从公开仓库外部人员的单接入的任务为 `external`（Q308），其余 `member`。读时推导，旧宿主不带。
    #[serde(default)]
    #[specta(optional)]
    pub actor_trust: super::intake::public_types::ActorTrust,
    /// 本人点「开始做」的时间（Q322，毫秒，见 `issues::self_start`）；旧宿主不带。
    #[serde(default)]
    #[specta(optional)]
    pub self_started_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueHistoryEntry {
    pub id: String,
    pub at: i64,
    pub actor: String,
    pub kind: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueMandateInfo {
    pub id: String,
    pub actor: String,
    /// 原始发起人（第一条授权的 actor，不可变）；越档批准后 `actor` 变成本人，它不变。
    pub initiator: String,
    pub strength: String,
    pub max_tier: Tier,
    pub policy_version: String,
    pub scope_note: String,
    pub revoked: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueDetail {
    pub issue: IssueRecord,
    pub links: Vec<IssueLink>,
    pub history: Vec<IssueHistoryEntry>,
    pub mandate: Option<IssueMandateInfo>,
    /// 待办上云附加信息（Q242 / Q261）；旧宿主不带。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub todo: Option<IssueTodoInfo>,
}

/// 详情页用的待办状态：已删除（显示「恢复」）、私密、是否有未写到 UB 的改动、能否删除、能否恢复
/// （接收方在途的派任务不能删、但删了的照样能恢复，两者分开判定）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueTodoInfo {
    pub deleted: bool,
    pub private: bool,
    pub unsynced: bool,
    pub deletable: bool,
    pub restorable: bool,
    /// 同事派任务还没结束、挡住删除的原因（Q291）：前端据此置灰删除按钮并提示；能删或不是派任务时不带。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub delete_block: Option<crate::issues::sync_shared::DeleteBlock>,
    /// 被撤回的派任务（Q242 ②）：前端按它显示「已撤回的任务」与空态；旧宿主不带。
    #[serde(default)]
    #[specta(optional)]
    pub revoked: bool,
    /// 执行区只读（钩子来源或由其他设备执行，同 `stabledge_guard`）：前端隐藏回复、结束、停止。
    #[serde(default)]
    #[specta(optional)]
    pub read_only: bool,
}

/// 收件箱：只含「需要我处理」的任务，`count` 恒等于 `items.len()`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueInbox {
    pub items: Vec<IssueRecord>,
    pub count: u32,
}

/// 界面需要的档位与上限。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IssuePolicyInfo {
    /// 本人派发时可选的档位（不含改生产）。
    pub dispatch_tiers: Vec<Tier>,
    pub default_tier: Tier,
    pub default_reviewer: ReviewerKind,
    pub policy_version: String,
    pub title_max_chars: u32,
    pub description_max_chars: u32,
    pub acceptance_max_chars: u32,
    pub priority_max: i32,
}

pub use super::delivery_claim::IssueDeliveryClaim;
/// 载荷与事件同放在 [`super::events`]；codegen 按这里的原路径登记，所以只在 codegen 下导出。
#[cfg(feature = "codegen")]
pub use super::events::{IssueChangedPayload, IssueDeliveryChangedPayload};
