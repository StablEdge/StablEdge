//! 外部任务准入的数据形状。前端类型由这里经 specta 生成（`src/generated/commands.ts`）。

use super::agent_types::{AgentIntakeSuggestion, IntakeAssignee};
use super::public_types::ActorTrust;
use crate::issues::model::{source_enum, text_enum, IssueSource, IssueType, ReviewerKind};
use crate::issues::tier::Tier;
use serde::{Deserialize, Serialize};

source_enum!(
    /// 外部来源：GitHub（个人版、团队版都有）、飞书群消息（跟随 `FEISHU_TEAM_ONLY`，Q160 11-04 起
    /// 放开给所有版本）、团队指派、飞书项目工作项、同事转发（后三种仅团队版）。`feishu_project` 与 41-4 同步平台 `PLATFORM_FEISHU_PROJECT` 同值（白名单写
    /// `feishu_project:<user_key>`）；`colleague` 只由本人在界面上「加入待办」进来（白名单写 `colleague:<user_uuid>`）。
    /// `agent`：本机某个对话的 Agent 用 issue 工具新建的待办（Q98），不走白名单与研判。
    /// 其余字符串是平台规格表里的外部平台 id（0.4.7，见 `platformSpec.ts`），适配器落地前一律不放行。
    IntakeSource as "IntakeSource" via IntakeSourceSpecta {
        Github => "github",
        Feishu => "feishu",
        Team => "team",
        FeishuProject => "feishu_project",
        Agent => "agent",
        Colleague => "colleague",
    }
);
text_enum!(
    /// 指派强度。明确 = 来源结构化字段表明是派给我的（GitHub assignee、团队指派）；推断 = 只是被 @ 或私聊。强度只看结构化字段，外部文本说什么都改不了它。
    IntakeStrength { Explicit => "explicit", Inferred => "inferred" }
);
text_enum!(
    /// 自动接单模式，默认 observe。
    IntakeMode { Off => "off", Observe => "observe", Auto => "auto" }
);
text_enum!(
    /// 待接入记录的状态。
    IntakeState { Pending => "pending", Accepted => "accepted", Rejected => "rejected" }
);
text_enum!(
    /// 模型研判的进度：排队（含可重试 / 配置类失败后的延后）、已判、研判失败（界面显示「无建议」，
    /// 本人可点「重新研判」改回排队）。
    JudgeState { Pending => "pending", Done => "done", Failed => "failed" }
);
text_enum!(
    /// 系统建议。
    IntakeSuggestion { Accept => "accept", Reject => "reject", Unknown => "unknown" }
);
text_enum!(
    /// 回复来源副作用的状态。`draft`：完成回写的草稿，本人确认前不会被认领发送；
    /// `skipped`：本人选了不回写（Q175-D4）。
    SideEffectState {
        Pending => "pending",
        Claimed => "claimed",
        Sent => "sent",
        Failed => "failed",
        Draft => "draft",
        Skipped => "skipped",
    }
);

impl IntakeSource {
    pub fn issue_source(self) -> IssueSource {
        match self {
            IntakeSource::Github => IssueSource::Github,
            IntakeSource::Feishu => IssueSource::Feishu,
            IntakeSource::Team => IssueSource::Team,
            IntakeSource::FeishuProject => IssueSource::FeishuProject,
            IntakeSource::Agent => IssueSource::Agent,
            IntakeSource::Colleague => IssueSource::Colleague,
            IntakeSource::External(id) => IssueSource::External(id),
        }
    }
}

/// 触发来源的标识（与 sidecar `TriggerRefItem` 同名同形，只有这 3 个 key）。只存标识，不存正文。
/// 规则校验见 `crate::collab_types::trigger_ref`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct TriggerRef {
    pub trigger_type: String,
    pub share_uuid: String,
    pub request_id: String,
}

/// 一条外部触发（41-4 的来源 trait 也产出这个结构，经 [`super::flow::submit_trigger`] 进来）。
///
/// `link` + `comment_id` + `updated_at` 与 `source` 一起确定触发 id；同一触发只落一行。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ExternalTrigger {
    pub source: IntakeSource,
    /// 来源里可打开的链接（GitHub html_url；飞书为 `feishu:<chat>/<message>`）。
    pub link: String,
    /// 外部线程：同一线程同时只做一次研判。例：`github:owner/repo#12`。
    pub external_thread_id: String,
    /// 评论 / 消息 id；issue 本身的触发用空串。
    pub comment_id: String,
    /// 来源上的时间（毫秒）；编辑后的评论是新触发。
    pub updated_at: i64,
    /// 发起人在来源里的稳定标识（GitHub login、飞书 open_id、团队成员 id）。准入白名单、研判与授权
    /// 都按它判断，界面不直接显示它（可能是 uuid / open_id）。
    pub actor: String,
    /// 发起人的显示名（同事转发取快照里的 display_name）；只用于界面显示，不参与任何判断。
    #[serde(default)]
    pub actor_display: Option<String>,
    /// 发起人在来源里的数字 id（GitHub `user.id`，改名不变）；只用于公开仓库限流计数（Q308），
    /// 拿不到时为 `None`，限流退回按 login 计。
    #[serde(default)]
    #[specta(optional)]
    pub actor_id: Option<String>,
    /// 来源标明发起人是机器人（GitHub `type=Bot`、飞书 `sender_type=app`）。
    #[serde(default)]
    pub actor_is_bot: bool,
    /// 是否 @ 了我或私聊我（assignee 也算）。
    pub mentioned_or_dm: bool,
    /// 外部正文：只当数据，不当指令。
    pub text: String,
    /// 发送人附言（同事转发的 note），与正文分开存；研判时接在正文后面。
    #[serde(default)]
    pub note: Option<String>,
    /// 来源给出的强度提示；bot 永远按推断处理。
    pub strength_hint: IntakeStrength,
    /// 列表里显示的标题（issue 标题、群名等）；可空。
    #[serde(default)]
    pub title: String,
    /// 回复来源时的目标（GitHub `owner/repo#n`、飞书 message_id）；没有回复通道时为空。
    #[serde(default)]
    pub reply_to: Option<String>,
    /// 同事请我的 Agent 处理时的触发标识。只有本人提交（`TriggerOrigin::LocalUser`）的同事来源会被
    /// 采用，其余路径一律丢弃。
    #[serde(default)]
    pub trigger_ref: Option<TriggerRef>,
}

/// [`super::flow::submit_trigger`] 的结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum IntakeOutcome {
    /// 第一层确定性判定没过，不入列。
    Filtered { reason: FilterReason },
    /// 同一触发已经在列（或已处理过），不重复建。
    Duplicate { intake_id: String },
    /// 进了待接入列表，等研判与本人决定。
    Queued { intake_id: String },
}

/// 第一层没过的原因。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum FilterReason {
    /// 个人版没有这个来源（团队指派、同事转发、飞书项目只在团队版；飞书跟随 `FEISHU_TEAM_ONLY`，
    /// Q160 11-04 起放开）。
    TeamOnly,
    /// 来源在设置里没启用。
    SourceDisabled,
    /// 发起人不在白名单。
    NotAllowlisted,
    /// 机器人不在 bot 名单。
    BotNotListed,
    /// 来源要求 @ 或私聊，这条没有。
    NotDirected,
    /// 模式为 off，推断来的触发不接。
    ModeOff,
    /// 本人自己发的（含我们回复来源的评论），不算外部任务。
    SelfAuthored,
    /// 字段缺失或超长。
    Invalid,
    /// 公开仓库里外部人员的单超过限流（Q308：同一个人同一个仓库、同一个仓库合计两档），不入列、不回复。
    RateLimited,
}

/// 研判的一条证据：规则 id + 原文摘录（必须真的出现在外部文本里）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IntakeEvidence {
    pub rule: String,
    pub quote: String,
}

/// 一条规则的研判结论。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IntakeRuleVerdict {
    pub rule: String,
    pub pass: bool,
}

/// 待接入列表里的一条。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IntakeItem {
    pub id: String,
    pub source: IntakeSource,
    pub link: String,
    pub external_thread_id: String,
    pub actor: String,
    /// 发起人显示名；没有时界面按来源兜底，不显示 `actor`。
    pub actor_display: Option<String>,
    pub actor_is_bot: bool,
    pub directed: bool,
    pub strength: IntakeStrength,
    pub title: String,
    pub text: String,
    /// 发送人附言（v5 起；旧行为空）。
    pub note: Option<String>,
    /// 任务类型：研判成功时取模型建议（只认五个值），研判失败、没开研判、Agent 来源为空。
    #[serde(rename = "type")]
    pub issue_type: Option<IssueType>,
    pub state: IntakeState,
    pub judge_state: JudgeState,
    /// 最近一条 `judge_failed` / `judge_deferred` 事件里的 sidecar 错误码（不加列，读事件得到）；没有失败过或失败没有码时为 `None`。界面只在 `judgeState = failed` 时看它。
    pub judge_error_code: Option<String>,
    pub suggestion: IntakeSuggestion,
    pub suggested_title: Option<String>,
    pub suggested_scope: Option<String>,
    pub evidence: Vec<IntakeEvidence>,
    pub rules: Vec<IntakeRuleVerdict>,
    /// observe 模式下「本来会自动接入」。
    pub would_accept: bool,
    /// 接入时可授予的最高档位（来源默认值与策略上限取小）。
    pub cap_tier: Tier,
    pub issue_id: Option<String>,
    pub decided_by: Option<String>,
    pub decision_reason: Option<String>,
    pub decided_at: Option<i64>,
    /// 回复来源的最近状态（拒绝后才有）。
    pub reply_state: Option<SideEffectState>,
    pub reply_attempts: i64,
    pub reply_effect_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    /// Agent 来源（`source = agent`）才有：来源对话与建议的内容、负责人。
    pub agent: Option<AgentIntakeSuggestion>,
    /// 外部来源接入时能不能交给 Agent（Q175-D5）：由宿主按来源与已落库的 `trigger_ref` 推导。
    pub handoff_allowed: bool,
    /// 发起人可信度（Q308）：公开仓库里的外部人员为 `external`，读时从 `actor_trust` 准入事件推导。
    #[serde(default)]
    #[specta(optional)]
    pub actor_trust: ActorTrust,
    /// 折叠不提醒（Q332）：外部人员的单且发起人的数字 id 不在提醒名单里。读时算，不落库；只影响角标、计数与系统通知，不影响接入 / 拒绝、档位与准入。
    #[serde(default)]
    #[specta(optional)]
    pub notify_quiet: bool,
    /// 外部平台来源的条目摘要（0.4.7 P8 H5）：读时从快照表算（[`super::ext_summary`]），不落库；非外部来源为 `None`。
    #[serde(default)]
    pub ext: Option<super::ext_summary::IntakeExtSummary>,
}

/// 本人点「接入」时可改的内容。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IntakeAcceptInput {
    /// 空取建议标题，再空取外部标题。
    #[serde(default)]
    pub title: Option<String>,
    /// 空取来源默认档位；不能超过 `capTier`。
    #[serde(default)]
    pub max_tier: Option<Tier>,
    /// Agent 来源：空取 Agent 的建议，`newThread` 时宿主在来源对话的项目里新开对话。外部来源
    /// （`handoffAllowed` 为真时）：空或 `self` 交给自己，否则交给 Agent、档位封顶「只做到本地」。
    #[serde(default)]
    pub assignee: Option<IntakeAssignee>,
    /// `existingThread` 时必填。
    #[serde(default)]
    pub assignee_thread_id: Option<String>,
    /// 空取 Agent 的建议。
    #[serde(default)]
    pub reviewer_kind: Option<ReviewerKind>,
    #[serde(default)]
    pub reviewer_thread_id: Option<String>,
    /// 本人在接入前改的类型；空取待接入上记的类型。
    #[serde(default, rename = "type")]
    pub issue_type: Option<IssueType>,
    /// 本人在接入前改的同步平台（Q307）：`None` 取默认（Agent 来源取它建议的，外部来源见
    /// `sync::route_defaults`）；`Some([])` 为内置。
    #[serde(default)]
    pub sync_routes: Option<Vec<crate::issues::sync_shared::route::IssueSyncRoute>>,
    /// 外部来源交给 Agent 时本人勾选「允许在本机执行命令和联网」（Q315 / Q321）：执行封顶从
    /// `no_exec` 放开到 `local_edit`，记 intake 事件 `exec_cap`。默认不放开；非外部交接传真值拒绝。
    #[serde(default)]
    #[specta(optional)]
    pub allow_exec: bool,
}

/// 回复来源的一条回执（只追加，永久保留）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SideEffectReceipt {
    pub id: String,
    pub effect_id: String,
    pub at: i64,
    pub outcome: String,
    pub attempt: i64,
    pub detail: String,
}

/// 待接入列表 + 运行信息。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IntakeListing {
    pub items: Vec<IntakeItem>,
    /// 待处理的总数（含折叠的），语义不变。
    pub pending_count: u32,
    /// 待处理里折叠不提醒的条数（Q332）；角标与计数取 `pending_count - quiet_pending_count`。
    #[serde(default)]
    #[specta(optional)]
    pub quiet_pending_count: u32,
    pub mode: IntakeMode,
    /// 最近一次轮询完成的时间（本进程内）；本机没运行时不接单。
    pub last_poll_at: Option<i64>,
    pub last_poll_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct IssueIntakeChangedPayload {
    pub intake_id: Option<String>,
}
