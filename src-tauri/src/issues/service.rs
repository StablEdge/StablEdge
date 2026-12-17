//! 命令层与 Gateway 路由共用的读写入口：打开库（本进程第一次打开时做重启收尾）、详情、收件箱、策略。

use super::codes::IssueResult;
use super::colleague::constants::{status as colleague_status, ROLE_ASSIGNEE, ROLE_ASSIGNER};
use super::constants::{
    ACCEPTANCE_MAX_CHARS, DESCRIPTION_MAX_CHARS, PRIORITY_MAX, TITLE_MAX_CHARS,
};
use super::mandate::{self, Policy, STRENGTH_EXPLICIT, STRENGTH_INFERRED};
use super::model::{
    AssigneeKind, IssueDetail, IssueInbox, IssueMandateInfo, IssuePolicyInfo, IssueRecord,
    IssueStatus, Phase, ReviewerKind,
};
use super::recovery;
use super::rows;
use super::tier::{Tier, SELF_DISPATCH_DEFAULT_TIER};
use rusqlite::Connection;
use std::path::Path;

/// 打开任务库；本进程第一次打开这个用户的库时顺带做重启收尾，并发出投递事件。
pub fn open(user_root: &Path) -> Result<Connection, String> {
    let mut conn = super::store::open(user_root)?;
    if recovery::first_open(user_root) {
        let (policy, now) = (Policy::current(), super::store::now_ms());
        match recovery::on_first_open(&mut conn, &policy, now) {
            Ok(threads) => threads.iter().for_each(|t| super::events::delivery(t)),
            Err(error) => tracing::warn!("issues: 重启收尾失败：{error}"),
        }
        match super::one_shot_legacy::run(&mut conn, &policy, now) {
            Ok(touched) => super::events::changed_many(&touched),
            Err(error) => tracing::warn!("issues: 撤回旧的长期越档授权失败：{error}"),
        }
    }
    Ok(conn)
}

pub fn detail(conn: &Connection, id: &str, now: i64) -> IssueResult<IssueDetail> {
    let issue = rows::get(conn, id, now)?.record;
    let initiator = mandate::initiator(conn, id)?;
    let mandate = mandate::latest(conn, id)?.map(|m| IssueMandateInfo {
        id: m.id,
        initiator: initiator.as_ref().unwrap_or(&m.actor).encode(),
        actor: m.actor.encode(),
        strength: if m.explicit {
            STRENGTH_EXPLICIT
        } else {
            STRENGTH_INFERRED
        }
        .to_owned(),
        max_tier: m.max_tier,
        policy_version: m.policy_version,
        scope_note: m.scope_note,
        revoked: m.revoked,
        created_at: m.created_at,
    });
    Ok(IssueDetail {
        links: rows::links(conn, id)?,
        history: rows::history(conn, id)?,
        issue,
        mandate,
        // 待办附加信息按形态取：团队版看 UB 同步与同事派任务，Me 只看本机。
        todo: Some(super::sync_shared::todo::todo_info(conn, id)?),
    })
}

/// 同事派给我、交给 Agent 做的任务：我已交回（UB `submitted`），而 Agent 的交付在派生状态里
/// 还是「待验收」（不是越档待批）。交回即认可（Q-161），这时在等对方验收，不再要我处理。派生状态
/// 保持不变：对方打回后 UB 状态变回 `returned`，自然回到「待你验收」。与前端
/// `colleague/inProgress.ts::isHandedBackDelivery` 同一口径。
pub fn handed_back_delivery(issue: &IssueRecord) -> bool {
    issue.status == IssueStatus::AwaitingReview
        && issue.escalation_tier.is_none()
        && issue.phase == Phase::Open
        && issue.colleague.as_ref().is_some_and(|info| {
            info.role == ROLE_ASSIGNEE && info.status == colleague_status::SUBMITTED
        })
}

/// 我派给同事、对方拒绝了，我还没处理（用户 11-16 定）：回流时已把负责人改回本人、进展回到空闲
/// （`colleague::remote` 的 `on_assigner`），派生状态是「空闲」，但要我改派或自己做。改派、交给 Agent、
/// 自己点「开始做」、停止或结束之后就不算；我自己收回的（`cancelled`）也不算。与前端
/// `colleague/assignerStatus.ts::isDeclinedBack` 同一口径，两边共用金样
/// `src-tauri/tests/fixtures/issue_declined_back_cases.json`。
pub fn declined_back(issue: &IssueRecord) -> bool {
    issue.phase == Phase::Open
        && !issue.stopped
        && issue.assignee_kind == AssigneeKind::SelfUser
        && issue.status == IssueStatus::Idle
        && issue.self_started_at.is_none()
        && issue.colleague.as_ref().is_some_and(|info| {
            info.role == ROLE_ASSIGNER && info.status == colleague_status::DECLINED
        })
}

/// 「需要我处理」：派生状态在 [`IssueStatus::needs_me`] 四类里且不是已交回、等对方验收的派任务，
/// 或是派给同事被拒绝、回到我手上的（[`declined_back`]）。收件箱列表与计数都经过这里。
pub fn needs_me(issue: &IssueRecord) -> bool {
    (issue.status.needs_me() && !handed_back_delivery(issue)) || declined_back(issue)
}

/// 收件箱：只列「需要我处理」的（见 [`needs_me`]）；计数就是列表长度。
pub fn inbox(conn: &Connection, now: i64) -> IssueResult<IssueInbox> {
    let items: Vec<_> = rows::list(conn, true, now)?
        .into_iter()
        .filter(needs_me)
        .collect();
    Ok(IssueInbox {
        count: u32::try_from(items.len()).unwrap_or(u32::MAX),
        items,
    })
}

pub fn policy_info(policy: &Policy) -> IssuePolicyInfo {
    let self_cap = policy.cap_for(mandate::ActorKind::SelfUser);
    IssuePolicyInfo {
        dispatch_tiers: Tier::ALL
            .into_iter()
            .filter(|tier| policy.allows(*tier) && *tier <= self_cap)
            .collect(),
        default_tier: SELF_DISPATCH_DEFAULT_TIER,
        default_reviewer: ReviewerKind::Human,
        policy_version: policy.version(),
        title_max_chars: TITLE_MAX_CHARS as u32,
        description_max_chars: DESCRIPTION_MAX_CHARS as u32,
        acceptance_max_chars: ACCEPTANCE_MAX_CHARS as u32,
        priority_max: PRIORITY_MAX,
    }
}
