//! 待接入单 → 「待接受」条目（[`super::items_of`] 三条路里的一条）：来源归类、来自谁、标题、
//! 待处理 / 自动接收的判定。和前端 `pendingItem.ts` 同一规则，对照同一份金样；改规则两边一起改。

use super::{
    colleague_from, pending_key, PendingAutoReason, PendingFromKind, PendingItem, PendingItemFrom,
    PendingItemRef, PendingSource, PendingState, AUTO_ACCEPTED_WINDOW_MS,
};
use crate::issues::intake::constants::DECIDED_BY_AUTO;
use crate::issues::intake::types::{IntakeItem, IntakeSource, IntakeState};

/// 待接入单属于哪种来源。同事来源只有带请求 id（`trigger_ref`）时宿主才不许交给 Agent
/// （`intake/handoff_rules.rs`），所以用 `handoff_allowed` 区分请求和转发。
fn intake_source(item: &IntakeItem) -> PendingSource {
    match item.source {
        IntakeSource::Agent => PendingSource::AgentProposal,
        IntakeSource::Colleague if item.handoff_allowed => PendingSource::ColleagueShare,
        IntakeSource::Colleague => PendingSource::ColleagueRequest,
        _ => PendingSource::External,
    }
}

fn intake_from(item: &IntakeItem, source: PendingSource) -> PendingItemFrom {
    let display = item.actor_display.as_deref().unwrap_or_default().trim();
    match source {
        PendingSource::AgentProposal => PendingItemFrom {
            kind: PendingFromKind::Agent,
            uuid: None,
            display: display.to_owned(),
        },
        PendingSource::External => {
            // 只有 GitHub 的 actor 是可读的登录名，其余来源的裸 id 不往外带（同前端 READABLE_ACTOR_SOURCES）。
            let readable = if item.source == IntakeSource::Github {
                item.actor.trim()
            } else {
                ""
            };
            PendingItemFrom {
                kind: PendingFromKind::External,
                uuid: None,
                display: if display.is_empty() {
                    readable
                } else {
                    display
                }
                .to_owned(),
            }
        }
        _ => colleague_from(item.actor.trim(), display),
    }
}

/// 同前端 `intakeHeadline`：标题 → 建议标题 → 正文，取第一个非空的。
fn headline(item: &IntakeItem) -> String {
    [
        Some(item.title.as_str()),
        item.suggested_title.as_deref(),
        Some(item.text.as_str()),
    ]
    .into_iter()
    .flatten()
    .find(|text| !text.is_empty())
    .unwrap_or_default()
    .to_owned()
}

fn intake_state(item: &IntakeItem, now: i64) -> Option<PendingState> {
    match item.state {
        IntakeState::Pending => Some(PendingState::Pending),
        IntakeState::Accepted
            if item.decided_by.as_deref() == Some(DECIDED_BY_AUTO)
                && item
                    .decided_at
                    .is_some_and(|at| now - at <= AUTO_ACCEPTED_WINDOW_MS) =>
        {
            Some(PendingState::AutoAccepted)
        }
        _ => None,
    }
}

/// 一条待接入单对应的条目；折叠的、已处理且不是近期自动接收的不出。
pub(super) fn from_intake(item: &IntakeItem, now: i64) -> Option<PendingItem> {
    // 折叠的外部单不进列表，和待办页、待办卡现在的口径一致。
    if item.notify_quiet {
        return None;
    }
    let state = intake_state(item, now)?;
    let source = intake_source(item);
    let auto = state == PendingState::AutoAccepted;
    Some(PendingItem {
        key: pending_key(source, &item.id),
        source,
        reference: PendingItemRef {
            intake_id: Some(item.id.clone()),
            ..Default::default()
        },
        title: headline(item),
        from: intake_from(item, source),
        created_at: item.created_at,
        due_at: item.agent.as_ref().and_then(|agent| agent.due_at),
        state,
        auto_reason: auto.then_some(PendingAutoReason::IntakeRule),
        issue_id: item.issue_id.clone().filter(|id| auto && !id.is_empty()),
        // 已自动接收的不再带：那是接收之前的提示（同前端 `fromIntake`）。
        would_accept: state == PendingState::Pending && item.would_accept,
    })
}
