//! 飞书派任务（41-3）接到远端控制渠道：渠道入站钩子 [`ChannelIntakeHook`]。
//!
//! 飞书的连接、凭据和收发只在 channel 里；这里只看规范化后的 [`InboundSignal`]，决定两件事：
//!
//! 1. **认领**（只看会话和前缀，不看准入结果）：勾选的任务群里 @ 机器人的消息一律认领，含被
//!    过滤和重复的——否则白名单外的人、或重投的同一条消息会转头去跑远端对话；其他会话里以
//!    [`TASK_PREFIXES`] 开头的才认领。认领的消息不跑远端对话。
//! 2. **入列**：认领的消息（以及补拉回来的任务群 @ 消息）造一条 [`ExternalTrigger`] 走准入，
//!    只在 `Queued` 时经渠道在原消息下回一句回执。
//!
//! 会话被撤销放行时失败即关闭：仍认领（不能退回去跑远端对话或被自动放行），但不入列、不回执。
//! 钩子跑在严格串行的入站队列上：只开一次库、一个短事务，回执异步发。

use super::channel_constants::{
    CHANNEL_ID_SEPARATOR, CHANNEL_LINK_PREFIX, RECEIPT_TEXT, TASK_PREFIXES,
};
use super::constants::FEISHU_TEAM_ONLY;
use super::dedupe_key::{dedupe_key, EffectKind};
use super::flow::{submit_trigger, IntakeContext};
use super::gate::team_edition;
use super::settings::{self, IntakeSettings};
use super::types::{ExternalTrigger, IntakeOutcome, IntakeSource, IntakeStrength};
use crate::channel::config::ConnectorProvider;
use crate::channel::intake_hook::{Claim, InboundSignal, IntakeHook};
use crate::issues::codes::{IssueError, IssueResult, ISSUE_STORE_FAILED};
use crate::issues::mandate::Policy;
use rusqlite::Connection;

/// 消息开头的 @ 占位（飞书正文里是 `@_user_1`）：判断前缀前先跳过。
const MENTION_SIGIL: char = '@';

/// 钩子对一条信号的结论：要不要认领，以及（可入列时）造好的触发。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HookDecision {
    pub claim: Claim,
    pub trigger: Option<ExternalTrigger>,
}

impl HookDecision {
    const OBSERVED: Self = Self {
        claim: Claim::Observed,
        trigger: None,
    };
}

/// 入列成功后要回的那一句：发给哪个账号的哪个会话、挂在哪条消息下、用哪个去重键。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReceiptPlan {
    pub account_id: String,
    pub peer_id: String,
    pub message_id: String,
    pub dedupe_key: String,
}

/// 这条信号属于设置里选定的那个飞书渠道账号，且飞书派任务在这台设备上可用。
/// 版本门槛跟随 [`FEISHU_TEAM_ONLY`]（Q160：11-04 起个人版、2C 版也放开）。
fn feishu_channel_active(signal: &InboundSignal, s: &IntakeSettings, team: bool) -> bool {
    (team || !FEISHU_TEAM_ONLY)
        && s.feishu.enabled
        && s.feishu.uses_channel()
        && signal.provider == ConnectorProvider::Lark.slug()
        && signal.account_id == s.feishu.account_id.trim()
}

/// 跳过开头的 @ 占位后，是否以任务前缀开头。
pub fn has_task_prefix(text: &str) -> bool {
    let mut rest = text.trim_start();
    while rest.starts_with(MENTION_SIGIL) {
        rest = rest
            .find(char::is_whitespace)
            .map_or("", |end| &rest[end..])
            .trim_start();
    }
    TASK_PREFIXES.iter().any(|prefix| rest.starts_with(prefix))
}

/// 纯逻辑：认不认领、造不造触发。不读库、不联网。
pub fn decide(signal: &InboundSignal, s: &IntakeSettings, team: bool) -> HookDecision {
    if !feishu_channel_active(signal, s, team) {
        return HookDecision::OBSERVED;
    }
    let task_group = !signal.is_dm && s.feishu.chat_ids.contains(&signal.conversation);
    let claimed = if task_group {
        signal.is_mention
    } else {
        has_task_prefix(&signal.text)
    };
    if !claimed {
        return HookDecision::OBSERVED;
    }
    HookDecision {
        claim: Claim::Claimed,
        // 撤销放行的会话：失败即关闭，认领但不入列（也就不会回执）。
        trigger: signal.peer_allowed.then(|| trigger(signal)).flatten(),
    }
}

/// 信号 → 触发。缺消息 id 或创建时间时造不出确定性 id，返回 `None`（认领照旧）。
pub fn trigger(signal: &InboundSignal) -> Option<ExternalTrigger> {
    let message_id = signal.message_id.as_deref()?;
    let created = signal.create_time_ms?;
    let chat = signal.conversation.as_str();
    let root = signal.root_id.as_deref().unwrap_or(message_id);
    Some(ExternalTrigger {
        source: IntakeSource::Feishu,
        link: format!("{CHANNEL_LINK_PREFIX}{chat}{CHANNEL_ID_SEPARATOR}{message_id}"),
        external_thread_id: format!("{CHANNEL_LINK_PREFIX}{chat}{CHANNEL_ID_SEPARATOR}{root}"),
        comment_id: message_id.to_owned(),
        // 取创建时间：实时与补拉两条路径对同一条消息算出同一个触发 id。
        updated_at: created,
        actor: signal.sender_id.clone(),
        // 只用于界面显示；飞书没给名字时界面按来源兜底。
        actor_display: signal.sender_name.clone(),
        actor_id: None,
        actor_is_bot: signal.is_bot,
        mentioned_or_dm: signal.is_mention || signal.is_dm,
        text: signal.text.clone(),
        // 附言只有同事转发才有；群消息没有。
        note: None,
        strength_hint: IntakeStrength::Inferred,
        title: String::new(),
        reply_to: Some(message_id.to_owned()),
        trigger_ref: None,
    })
}

/// 读设置、判定、入列，都在一次打开的库上。返回认领结论与（入列成功时）回执计划。
pub fn ingest(
    conn: &mut Connection,
    team: bool,
    policy: &Policy,
    now: i64,
    signal: &InboundSignal,
) -> IssueResult<(Claim, Option<ReceiptPlan>)> {
    let s = settings::load(conn)?;
    let decision = decide(signal, &s, team);
    let Some(trigger) = decision.trigger else {
        return Ok((decision.claim, None));
    };
    let mut ctx = IntakeContext {
        conn,
        team_edition: team,
        policy,
        now,
    };
    let receipt = match submit_trigger(&mut ctx, trigger.clone())? {
        IntakeOutcome::Queued { intake_id } => Some(ReceiptPlan {
            account_id: signal.account_id.clone(),
            peer_id: signal.conversation.clone(),
            message_id: trigger.comment_id.clone(),
            dedupe_key: dedupe_key(&intake_id, EffectKind::Receipt),
        }),
        IntakeOutcome::Duplicate { .. } | IntakeOutcome::Filtered { .. } => None,
    };
    Ok((decision.claim, receipt))
}

/// 装在 channel 入站队列上的钩子。账号作用域（user_root、tenant）每次调用时从 `AppState` 取，
/// 切换账号后自然换库，与 `runtime::run_once` 同口径。
#[derive(Debug, Default)]
pub struct ChannelIntakeHook;

impl ChannelIntakeHook {
    fn run(&self, signal: &InboundSignal) -> IssueResult<(Claim, Option<ReceiptPlan>)> {
        let state = crate::host::app_state();
        let mut conn = crate::issues::store::open(&state.user_root())
            .map_err(|message| IssueError::new(ISSUE_STORE_FAILED, message))?;
        let team = team_edition(&state.tenant_id());
        let now = crate::issues::store::now_ms();
        ingest(&mut conn, team, &Policy::current(), now, signal)
    }
}

impl IntakeHook for ChannelIntakeHook {
    fn on_inbound(&self, signal: &InboundSignal) -> Claim {
        match self.run(signal) {
            Ok((claim, receipt)) => {
                if let Some(plan) = receipt {
                    super::runtime::announce(None);
                    // 研判不必等下一轮 60 秒。
                    super::runtime::poll_now();
                    send_receipt(plan);
                }
                claim
            }
            Err(error) => {
                tracing::warn!(code = error.code, "issues intake: channel hook failed");
                // 库打不开就读不到设置、无从判断是不是任务群：退回远端控制原有的准入，不放宽什么。
                Claim::Observed
            }
        }
    }
}

fn send_receipt(plan: ReceiptPlan) {
    crate::runtime::spawn_background(async move {
        let state = crate::host::app_state();
        let reply = crate::channel::intake_reply::IntakeReply {
            provider: ConnectorProvider::Lark,
            account_id: &plan.account_id,
            peer_id: &plan.peer_id,
            message_id: &plan.message_id,
            text: RECEIPT_TEXT,
            dedupe_key: &plan.dedupe_key,
        };
        if let Err(failure) = crate::channel::intake_reply::send(state, &reply).await {
            tracing::warn!(?failure, "issues intake: receipt not delivered");
        }
    });
}
