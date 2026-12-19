//! 确认卡的宿主执行（方案 C t1f）。
//!
//! sidecar 的 `issue` 工具派任务给同事、处理同事任务 / 外部审批，`share_with_colleague` 转发给同事时
//! 不直接动手，而是发一张提问卡（`ask_user_question`，`input_kind` 为 `task_dispatch_confirm` /
//! `task_action_confirm` / `share_confirm`），等本人确认。
//! 图形版由前端在本人点「确认」后执行（`features/issues/agent-dispatch`、`agent-task-action`、
//! `features/collab/colleague-share/agent-card`）再作答；
//! 纯终端宿主没有前端，这一步搬到宿主：
//!
//! 1. 终端桥把本连接那一轮的提问帧交给 [`cards_in`]，登记进连接自己的 [`Cards`]；
//! 2. 终端里的人看卡（`question.confirm.prepare` → [`prepare`]）、确认或取消（`question.confirm` →
//!    [`confirm`]）：宿主核对账号、抢手机锁、执行、作答，一张卡只执行一次。
//!
//! 执行口径逐条照图形版移植（见 [`task_dispatch`]、[`task_action`]、`ext_decide`、`share` 文件头），
//! 只调已有宿主命令的主体，不新增业务。转发卡发不出去（内容超限、来源缺失、UB 失败）时不作答，
//! 卡回到待确认（[`Refusal::Retryable`]）；一张转发卡只执行一次（[`share_exec::run_once`]）。
//!
//! 手机也能确认转发卡和派待办卡：宿主每轮的确认卡同时登记进进程级登记处（[`shared`]），没有界面
//! 窗口时由宿主准备表单、替手机执行（`phone_form` / `phone_exec` / `phone_dispatch`）。
//!
//! 转发卡、「手机替同事执行」与外部审批卡只属于团队版，统一挂在 `team_cards` 登记点下，个人版不编
//! （StablEdge Me D12b、Q-604 乙）。

mod app_host;
mod flow;
mod frame;
mod phone_lock;
mod registry;
// 派待办卡也走备忘里的“只执行一次”；其余字段只有转发卡用，个人版里闲置。
#[cfg_attr(feature = "me", allow(dead_code))]
mod share_constants;
#[cfg_attr(feature = "me", allow(dead_code))]
mod share_memo;
pub(crate) mod shared;
mod task_action;
mod task_action_exec;
mod task_action_intake;
mod task_dispatch;
mod task_dispatch_exec;
#[cfg(not(feature = "me"))]
mod team_cards;

#[cfg(test)]
mod flow_tests;

use serde_json::{json, Value};

pub(crate) use app_host::AppHost;
pub(crate) use flow::{confirm, prepare, prepare_with, Decision, Reply};
pub(crate) use frame::cards_in;
pub(crate) use registry::{Card, Cards};
/// 纯终端 / 渠道对话重建 history 也用这条前缀（`commands::storage::channel_history`）。
pub(crate) use share_constants::SUMMARY_HANDOFF_PREFIX;
#[cfg(all(test, not(feature = "me")))]
pub(crate) use team_cards::ShareOutcome;
#[cfg(not(feature = "me"))]
pub(crate) use team_cards::{
    execute_dispatch_for_phone, execute_for_phone, is_recipients_field, prepare_phone_form,
    share_summary,
};

/// 作答的确认标记（与 sidecar `issue_dispatch_constants.py` / `issue_inbox_constants.py` 同值）。
pub(crate) mod markers {
    /// 派发：至少走完一遍（逐人结果在回执里）。
    pub const DISPATCHED: &str = "task_dispatched";
    pub const DISPATCH_CANCELLED: &str = "task_dispatch_cancelled";
    /// 任务操作（含外部审批）：执行成功 / 本人取消 / 执行失败（回执开头是错误码）。
    pub const ACTION_DONE: &str = "task_action_done";
    pub const ACTION_CANCELLED: &str = "task_action_cancelled";
    pub const ACTION_FAILED: &str = "task_action_failed";
    /// 转发：至少一人送达 / 本人取消（与 sidecar 同值；只有团队版有转发卡）。
    #[cfg(not(feature = "me"))]
    pub const SHARE_SENT: &str = "share_sent";
    #[cfg(not(feature = "me"))]
    pub const SHARE_CANCELLED: &str = "share_cancelled";
}

/// 宿主执行的三类卡。外部审批（`decide_external`）是任务操作卡的一种动作。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    TaskDispatch,
    TaskAction,
    #[cfg(not(feature = "me"))]
    Share,
}

impl Kind {
    pub fn from_input_kind(input_kind: &str) -> Option<Self> {
        match input_kind {
            "task_dispatch_confirm" => Some(Self::TaskDispatch),
            "task_action_confirm" => Some(Self::TaskAction),
            #[cfg(not(feature = "me"))]
            "share_confirm" => Some(Self::Share),
            _ => None,
        }
    }

    /// 线上名（`prepare` 应答的 `kind`，也是能力串的后缀）。
    pub fn as_str(self) -> &'static str {
        match self {
            Self::TaskDispatch => "task_dispatch",
            Self::TaskAction => "task_action",
            #[cfg(not(feature = "me"))]
            Self::Share => "share",
        }
    }

    pub fn cancelled_marker(self) -> &'static str {
        match self {
            Self::TaskDispatch => markers::DISPATCH_CANCELLED,
            Self::TaskAction => markers::ACTION_CANCELLED,
            #[cfg(not(feature = "me"))]
            Self::Share => markers::SHARE_CANCELLED,
        }
    }

    /// 派发卡和转发卡与手机共用确认锁（同图形版：两类卡的发送与取消都走锁）。
    pub fn uses_phone_lock(self) -> bool {
        match self {
            Self::TaskDispatch => true,
            #[cfg(not(feature = "me"))]
            Self::Share => true,
            Self::TaskAction => false,
        }
    }
}

/// 一次作答：确认标记 + free_text 回执。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Outcome {
    pub marker: &'static str,
    pub receipt: String,
}

/// 执行完：作答内容，以及转发记录有没有写回对话（只有转发卡有，其余为 `None`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Executed {
    pub outcome: Outcome,
    pub metadata_saved: Option<bool>,
}

impl Executed {
    pub fn plain(outcome: Outcome) -> Self {
        Self {
            outcome,
            metadata_saved: None,
        }
    }
}

/// 没执行成、可以重试的原因（不作答，卡回到待确认）。
/// 只有转发卡的执行会造这些原因；个人版没有转发卡，终端桥的映射仍保留。
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) enum Retry {
    /// 打码后的正文超过上限。
    TooLarge { bytes: usize, max_bytes: usize },
    /// 发起对话读不到（已删、id 不对），或里面没有能转的内容。
    SourceMissing { thread_id: String },
    /// 发给 UB 失败，或全部收件人被拒收：`detail` 是错误码（全部被拒为 `rejected`）。
    SendFailed { detail: String, retryable: bool },
    /// 当前不在企业上下文（个人账号，或 UB 回 401「enterprise context required」）。
    NotEnterprise,
    /// 本人还没实名（UB 403 / 4501）。
    RealNameRequired,
    /// 被 UB 限流（429）：不自动重试，提示稍后再试。
    RateLimited,
}

/// 宿主没执行（或执行了但没能作答）的原因；终端桥映射成 `TUI_BRIDGE_CONFIRM_*`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Refusal {
    /// 本连接没登记这张卡（不是本连接的轮次、轮次已结束、被挤出登记表）。
    NotFound,
    /// 卡里的动作宿主不认识。
    UnsupportedKind,
    /// 这张卡正在执行。
    Busy,
    /// 这张卡已经确认或取消过。
    AlreadyResolved { marker: String },
    /// 手机上正在确认这张卡。
    BusyPhone,
    /// 题面或本人改的字段不合法：带字段名。
    FieldsInvalid(String),
    /// 卡到达后切换过账号。
    ScopeChanged,
    /// 有同事只有名字、没有 `user_uuid`：带这些名字。
    RecipientsUnresolved(Vec<String>),
    /// 已执行（或已取消），但 sidecar 没收下作答：带作答内容与原因。
    AnswerLate { outcome: Outcome, detail: String },
    /// 没执行成，可以重试（卡已回到待确认，没作答）。
    #[cfg_attr(feature = "me", allow(dead_code))]
    Retryable(Retry),
}

/// 确认后要执行的内容（题面 + 本人改过的字段，已校验）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Plan {
    Dispatch(task_dispatch::DispatchSpec),
    Action(task_action::ActionPlan),
    #[cfg(not(feature = "me"))]
    Ext(team_cards::ExtPlan),
    #[cfg(not(feature = "me"))]
    Share(Box<team_cards::SharePlan>),
}

/// 按卡类与题面做执行计划：`edits` 是本人在终端里改的字段（没有为 `null`），`turn_thread` 是这一轮的对话。
pub(crate) fn plan(
    kind: Kind,
    question: &Value,
    edits: &Value,
    turn_thread: &str,
) -> Result<Plan, Refusal> {
    match kind {
        Kind::TaskDispatch => task_dispatch::plan(question, edits).map(Plan::Dispatch),
        #[cfg(not(feature = "me"))]
        Kind::TaskAction if team_cards::ext_is(question) => {
            team_cards::ext_plan(question, edits).map(Plan::Ext)
        }
        Kind::TaskAction => task_action::plan(question, edits, turn_thread).map(Plan::Action),
        #[cfg(not(feature = "me"))]
        Kind::Share => {
            team_cards::share_plan(question, edits).map(|plan| Plan::Share(Box::new(plan)))
        }
    }
}

/// `prepare` 应答里的 `card`：规整后的题面，给终端显示与编辑。
pub(crate) fn view(kind: Kind, question: &Value) -> Result<Value, Refusal> {
    match kind {
        Kind::TaskDispatch => task_dispatch::view(question),
        #[cfg(not(feature = "me"))]
        Kind::TaskAction if team_cards::ext_is(question) => team_cards::ext_view(question),
        Kind::TaskAction => task_action::view(question),
        #[cfg(not(feature = "me"))]
        Kind::Share => team_cards::share_basic_view(question),
    }
}

/// 交给 sidecar 的作答 JSON 串（同图形版 `taskDispatchAnswer` / `taskActionAnswer`）。
pub(crate) fn answer_body(sub_id: &str, outcome: &Outcome) -> String {
    json!({
        "answers": [{
            "question_id": sub_id,
            "selected": [outcome.marker],
            "free_text": outcome.receipt,
        }]
    })
    .to_string()
}

/// 题面里取字符串（不是字符串按空串，同图形版 `text()`）。
fn text_of(spec: &Value, field: &str) -> String {
    spec.get(field)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

/// 题面里取整数（不是整数按没有，同图形版 `integer()`）。
fn integer_of(spec: &Value, field: &str) -> Option<i64> {
    spec.get(field).and_then(Value::as_i64)
}
