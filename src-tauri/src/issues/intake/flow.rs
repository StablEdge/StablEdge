//! 准入主流程：[`submit_trigger`]（第一层 + 去重入列）与 [`apply_judgement`]（第二层结论 + 模式）。
//!
//! 模式：
//! - off：推断来的触发在第一层就挡掉；明确指派照样进待接入；
//! - observe（默认）：研判建议接入的推断触发只记一条「本来会接入」（带建议标题与范围），不接入；
//! - auto：研判建议接入的推断触发由宿主替本人点「接入」，档位取来源默认值（已按策略封顶）。
//!
//! 明确指派在任何模式下都只进待接入列表，等本人决定。公开仓库里外部人员的单（Q308，
//! `actor_trust = external`）任何模式下都不自动接入，auto 模式下也只记建议。

use super::constants::TEXT_SECTION_MAX_CHARS;
use super::constants::{ACTOR_MAX_CHARS, LINK_MAX_CHARS, TEXT_MAX_CHARS};
use super::decide::{self, Decider};
use super::gate::TriggerOrigin;
use super::judge::{self, Judgement, RawJudgement};
use super::judge_client::JudgeError;
use super::public_gate::{self, GateEnv, Passed};
use super::public_types::ActorTrust;
use super::settings;
use super::source_settings;
use super::store::{self, event_kind, NewIntake};
use super::trigger_id::trigger_id;
use super::types::{
    ExternalTrigger, FilterReason, IntakeAcceptInput, IntakeMode, IntakeOutcome, IntakeSource,
    IntakeState, IntakeStrength, IntakeSuggestion, JudgeState,
};
use crate::issues::codes::IssueResult;
use crate::issues::constants::TITLE_MAX_CHARS;
use crate::issues::mandate::Policy;
use rusqlite::{params, Connection, TransactionBehavior};

/// [`submit_trigger`] 的上下文：任务库连接、是否团队版、当前授权策略、时间。
pub struct IntakeContext<'a> {
    pub conn: &'a mut Connection,
    pub team_edition: bool,
    pub policy: &'a Policy,
    pub now: i64,
}

fn clip(text: &str, max: usize) -> String {
    text.trim().chars().take(max).collect()
}

/// 可选字段截断；去空白后为空记为 `None`。
fn clip_opt(text: Option<&str>, max: usize) -> Option<String> {
    text.map(|t| clip(t, max)).filter(|t| !t.is_empty())
}

/// 外部触发进准入。第一层没过返回 `Filtered`；同一触发已在库里返回 `Duplicate`；
/// 否则落一行待接入（研判排队），返回 `Queued`。
///
/// 本机轮询与以后的来源（如 Slack）调用这里；自己开 IMMEDIATE 事务。已在写事务里的调用方
/// （41-4 的拉取出口）用 [`submit_trigger_on`]。同一触发不论从哪条路进来都只落一行。
pub fn submit_trigger(
    ctx: &mut IntakeContext<'_>,
    trigger: ExternalTrigger,
) -> IssueResult<IntakeOutcome> {
    submit_trigger_as(ctx, trigger, TriggerOrigin::External)
}

/// 同 [`submit_trigger`]，另带触发来路。`TriggerOrigin::LocalUser` 只能由宿主代码构造
/// （本人在界面上「加入待办」）；外部来源一律走 [`submit_trigger`]。
pub fn submit_trigger_as(
    ctx: &mut IntakeContext<'_>,
    trigger: ExternalTrigger,
    origin: TriggerOrigin,
) -> IssueResult<IntakeOutcome> {
    if let Some(filtered) = invalid(&trigger) {
        return Ok(filtered);
    }
    let tx = ctx
        .conn
        .transaction_with_behavior(TransactionBehavior::Immediate)?;
    let outcome =
        submit_trigger_on_as(&tx, ctx.team_edition, ctx.policy, ctx.now, trigger, origin)?;
    // Duplicate 也提交：外部人员并进待接入的评论在这里记了 `thread_followup`（其余 Duplicate 什么都没写）。
    if !matches!(outcome, IntakeOutcome::Filtered { .. }) {
        tx.commit()?;
    }
    Ok(outcome)
}

fn invalid(trigger: &ExternalTrigger) -> Option<IntakeOutcome> {
    let actor = trigger.actor.trim();
    let link = trigger.link.trim();
    // Agent 来源只能走 `agent::create`（宿主按调用方解析来源对话），外部触发冒充不了。
    let bad = trigger.source == IntakeSource::Agent
        || actor.is_empty()
        || link.is_empty()
        || actor.chars().count() > ACTOR_MAX_CHARS
        || link.chars().count() > LINK_MAX_CHARS
        || trigger.external_thread_id.trim().is_empty();
    bad.then_some(IntakeOutcome::Filtered {
        reason: FilterReason::Invalid,
    })
}

/// 与 [`submit_trigger`] 同一套判定与落库，但不开事务、不提交、不用 SAVEPOINT。
///
/// **调用方必须已持有写事务**（IMMEDIATE），并负责提交或回滚：41-4 的拉取出口把「记下已处理」
/// 与「入列」放在同一个事务里，这里出错时两者一起撤销，下一轮还能再进来。
#[cfg_attr(feature = "me", allow(dead_code))]
pub fn submit_trigger_on(
    conn: &Connection,
    team_edition: bool,
    policy: &Policy,
    now: i64,
    trigger: ExternalTrigger,
) -> IssueResult<IntakeOutcome> {
    submit_trigger_on_as(
        conn,
        team_edition,
        policy,
        now,
        trigger,
        TriggerOrigin::External,
    )
}

/// 同 [`submit_trigger_on`]，另带触发来路（见 [`submit_trigger_as`]）。
///
/// `trigger_ref` 只在「本人提交的同事来源」时采用，且再过一次严格规则（不合规就不写，档位不受影响）；
/// 其余路径一律丢弃。事件里只存标识，不存正文。
pub fn submit_trigger_on_as(
    conn: &Connection,
    team_edition: bool,
    policy: &Policy,
    now: i64,
    trigger: ExternalTrigger,
    origin: TriggerOrigin,
) -> IssueResult<IntakeOutcome> {
    if let Some(filtered) = invalid(&trigger) {
        return Ok(filtered);
    }
    let mut settings = settings::load(conn)?;
    // 外部平台来源：绑定里的本人 id 填进设置，第一层以此排除本人触发的条目。
    source_settings::attach_self_id(conn, &mut settings, trigger.source)?;
    let trigger_ref = if origin.local_colleague(trigger.source) {
        crate::collab_types::trigger_ref::sanitize(trigger.trigger_ref.as_ref())
    } else {
        None
    };
    let env = GateEnv {
        team_edition,
        policy,
        origin,
        now,
    };
    let (admission, external) = match public_gate::admit(conn, &trigger, &settings, &env)? {
        Ok(Passed::Admitted(admission, external)) => (admission, external),
        Ok(Passed::FollowedUp(intake_id)) => return Ok(IntakeOutcome::Duplicate { intake_id }),
        Err(reason) => return Ok(IntakeOutcome::Filtered { reason }),
    };
    let actor = trigger.actor.trim();
    let link = trigger.link.trim();
    let id = trigger_id(&trigger);
    let actor_display = clip_opt(trigger.actor_display.as_deref(), ACTOR_MAX_CHARS);
    let note = clip_opt(trigger.note.as_deref(), TEXT_SECTION_MAX_CHARS);
    let inserted = store::insert(
        conn,
        &NewIntake {
            id: &id,
            source: trigger.source,
            link,
            external_thread_id: trigger.external_thread_id.trim(),
            comment_id: trigger.comment_id.trim(),
            updated_at: trigger.updated_at,
            actor,
            actor_display: actor_display.as_deref(),
            actor_is_bot: trigger.actor_is_bot,
            directed: trigger.mentioned_or_dm,
            strength: admission.strength,
            title: &clip(&trigger.title, TITLE_MAX_CHARS),
            text: &clip(&trigger.text, TEXT_MAX_CHARS),
            note: note.as_deref(),
            reply_to: trigger.reply_to.as_deref().map(str::trim),
            cap_tier: admission.cap_tier,
            judge_state: JudgeState::Pending,
        },
        now,
    )?;
    if !inserted {
        return Ok(IntakeOutcome::Duplicate { intake_id: id });
    }
    store::add_event(
        conn,
        &id,
        event_kind::QUEUED,
        admission.strength.as_str(),
        now,
    )?;
    if let Some(trigger_ref) = trigger_ref.as_ref() {
        store::add_event(conn, &id, event_kind::TRIGGER_REF, &json(trigger_ref), now)?;
    }
    if let Some(mark) = external.as_ref() {
        public_gate::mark(conn, &id, mark, now)?;
    }
    Ok(IntakeOutcome::Queued { intake_id: id })
}

fn json(value: &impl serde::Serialize) -> String {
    serde_json::to_string(value).unwrap_or_default()
}

/// 研判之后发生了什么。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JudgeEffect {
    /// 只记了建议（含 observe 的「本来会接入」）。
    Recorded,
    /// auto 模式替本人接入了，带新任务 id。
    AutoAccepted(String),
    /// 研判失败，界面显示「无建议」。
    Failed,
    /// 研判没成但可延后（可重试或配置类码）：保持排队，租约过期后下一轮自然重试。
    Deferred,
    /// 记录已不在待处理（本人先一步处理了），什么都没改。
    Skipped,
}

/// 写入研判结论并按模式处理。`raw` 是 sidecar 的原始结论或结构化的失败原因。
/// 结束时放掉线程锁；延后时留着锁，等租约（`JUDGE_LEASE_MS`）过期后下一轮再试。
pub fn apply_judgement(
    conn: &mut Connection,
    intake_id: &str,
    raw: Result<RawJudgement, JudgeError>,
    policy: &Policy,
    now: i64,
) -> IssueResult<JudgeEffect> {
    let effect = record(conn, intake_id, raw, policy, now);
    if !matches!(effect, Ok(JudgeEffect::Deferred)) {
        judge::release(conn, intake_id)?;
    }
    effect
}

fn record(
    conn: &mut Connection,
    intake_id: &str,
    raw: Result<RawJudgement, JudgeError>,
    policy: &Policy,
    now: i64,
) -> IssueResult<JudgeEffect> {
    let row = store::get(conn, intake_id)?;
    if row.item.state != IntakeState::Pending || row.item.judge_state != JudgeState::Pending {
        return Ok(JudgeEffect::Skipped);
    }
    let checked = raw
        .and_then(|raw| judge::validate(&raw, &judge::judge_text(&row)).map_err(JudgeError::local));
    let judgement: Judgement = match checked {
        Ok(judgement) => judgement,
        Err(error) => return record_failure(conn, intake_id, &error, now),
    };
    let mode = super::source_settings::mode_for(&settings::load(conn)?, row.item.source);
    let inferred_accept = judgement.suggestion == IntakeSuggestion::Accept
        && row.item.strength == IntakeStrength::Inferred;
    // 外部人员的单任何模式下都只记建议，不自动接入，也不记「本来会接入」。
    let auto_allowed = row.item.actor_trust == ActorTrust::Member;
    let would_accept = inferred_accept && auto_allowed && mode == IntakeMode::Observe;
    let tx = conn.transaction()?;
    tx.execute(
        "UPDATE issue_intake SET judge_state = ?1, suggestion = ?2, suggested_title = ?3,
             suggested_scope = ?4, evidence_json = ?5, rules_json = ?6, would_accept = ?7,
             updated_at = ?8, type = ?10 WHERE id = ?9",
        params![
            JudgeState::Done.as_str(),
            judgement.suggestion.as_str(),
            judgement.suggested_title,
            judgement.suggested_scope,
            json(&judgement.evidence),
            json(&judgement.rules),
            would_accept,
            now,
            intake_id,
            crate::issues::issue_type::type_text(judgement.suggested_type)
        ],
    )?;
    store::add_event(
        &tx,
        intake_id,
        event_kind::JUDGED,
        judgement.suggestion.as_str(),
        now,
    )?;
    if would_accept {
        let detail = json(&serde_json::json!({
            "title": judgement.suggested_title,
            "scope": judgement.suggested_scope,
            "tier": row.item.cap_tier,
        }));
        store::add_event(&tx, intake_id, event_kind::WOULD_ACCEPT, &detail, now)?;
    }
    tx.commit()?;
    if inferred_accept && auto_allowed && mode == IntakeMode::Auto {
        let issue_id = decide::accept(
            conn,
            intake_id,
            &IntakeAcceptInput::default(),
            Decider::Auto,
            policy,
            now,
        )?;
        // Q305：与本人接入（`commands::issue_intake`）同一个回执入口，去重在入口里（每任务一条）。
        super::writeback::enqueue_intake_receipt_or_warn(conn, &issue_id, now);
        return Ok(JudgeEffect::AutoAccepted(issue_id));
    }
    Ok(JudgeEffect::Recorded)
}

/// 可延后的失败只记 `judge_deferred`、保持排队；其余（含延后次数到上限）写 `Failed`。
/// 事件里只存码与截断后的文本。
fn record_failure(
    conn: &mut Connection,
    intake_id: &str,
    error: &JudgeError,
    now: i64,
) -> IssueResult<JudgeEffect> {
    let tx = conn.transaction()?;
    let detail = judge::error_detail(error);
    if judge::should_defer(&tx, intake_id, error)? {
        store::add_event(&tx, intake_id, event_kind::JUDGE_DEFERRED, &detail, now)?;
        tx.commit()?;
        return Ok(JudgeEffect::Deferred);
    }
    tx.execute(
        "UPDATE issue_intake SET judge_state = ?1, updated_at = ?2 WHERE id = ?3",
        params![JudgeState::Failed.as_str(), now, intake_id],
    )?;
    store::add_event(&tx, intake_id, event_kind::JUDGE_FAILED, &detail, now)?;
    tx.commit()?;
    Ok(JudgeEffect::Failed)
}
