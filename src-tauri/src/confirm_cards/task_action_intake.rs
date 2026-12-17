//! 任务操作卡 accept 待接入时的接入输入：负责人、验收人、档位。
//!
//! 照图形版 `todoAccept.ts` 的 `intakeInput`（交给本对话）与 `taskActionRun.ts` 的 `intakeInput`
//! （交给新对话 / 本人），取值口径同待接入详情：
//! - Agent 来源：交给本对话 / 新对话时沿用 Agent 建议的验收人，不设档位（宿主取来源默认）；
//! - 外部来源：验收人是本人；交给 Agent（本对话 / 新对话）时档位封顶「只做到本地」，取封顶内最高一档；
//!   不放开执行封顶（`allow_exec = false`，Agent 不能替本人勾）；
//! - 交给本人：两种来源都是本人验收，档位取来源上限内最高一档。

use super::task_action::ToThread;
use crate::issues::intake::agent_types::{AgentIntakeSuggestion, IntakeAssignee};
use crate::issues::intake::handoff_constants::EXTERNAL_HANDOFF_CAP;
use crate::issues::intake::types::{IntakeAcceptInput, IntakeItem};
use crate::issues::model::ReviewerKind;
use crate::issues::tier::Tier;

/// Agent 来源建议的验收人。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SuggestedReviewer {
    pub kind: ReviewerKind,
    pub thread_id: Option<String>,
}

impl SuggestedReviewer {
    fn of(agent: &AgentIntakeSuggestion) -> Self {
        Self {
            kind: agent.reviewer_kind,
            thread_id: agent.reviewer_thread_id.clone(),
        }
    }
}

/// `cap` 以内可授予的最高一档（同图形版 `tiersUpTo(cap)` 的最后一项，没有时取 `cap`）。
pub(crate) fn top_tier(cap: Tier) -> Tier {
    Tier::ALL
        .into_iter()
        .rfind(|tier| *tier <= cap && tier.grantable())
        .unwrap_or(cap)
}

/// 外部来源交给 Agent 时的档位：封顶「只做到本地」后取最高一档。
fn handoff_tier(cap: Tier) -> Tier {
    top_tier(cap.min(EXTERNAL_HANDOFF_CAP))
}

/// 按条目接入：`thread` 是 accept 交给的对话（`to = This` 时用）。
pub(crate) fn intake_input(item: &IntakeItem, to: ToThread, thread: &str) -> IntakeAcceptInput {
    let reviewer = item.agent.as_ref().map(SuggestedReviewer::of);
    input_for(item.cap_tier, reviewer, to, thread)
}

/// [`intake_input`] 的主体：`reviewer` 为 `Some` 表示 Agent 来源。
pub(crate) fn input_for(
    cap: Tier,
    reviewer: Option<SuggestedReviewer>,
    to: ToThread,
    thread: &str,
) -> IntakeAcceptInput {
    let (assignee, assignee_thread_id) = match to {
        ToThread::This => (IntakeAssignee::ExistingThread, Some(thread.to_owned())),
        ToThread::New => (IntakeAssignee::NewThread, None),
        ToThread::SelfUser => (IntakeAssignee::SelfUser, None),
    };
    let base = IntakeAcceptInput {
        assignee: Some(assignee),
        assignee_thread_id,
        ..IntakeAcceptInput::default()
    };
    match (to, reviewer) {
        (ToThread::SelfUser, _) => human(base, top_tier(cap)),
        (_, Some(reviewer)) => {
            let reviewer_thread_id = match reviewer.kind {
                ReviewerKind::Agent => Some(reviewer.thread_id.unwrap_or_default()),
                ReviewerKind::Human => None,
            };
            IntakeAcceptInput {
                reviewer_kind: Some(reviewer.kind),
                reviewer_thread_id,
                ..base
            }
        }
        (_, None) => human(base, handoff_tier(cap)),
    }
}

/// 本人验收、显式档位。
fn human(base: IntakeAcceptInput, tier: Tier) -> IntakeAcceptInput {
    IntakeAcceptInput {
        reviewer_kind: Some(ReviewerKind::Human),
        reviewer_thread_id: None,
        max_tier: Some(tier),
        allow_exec: false,
        ..base
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agent(kind: ReviewerKind, thread: Option<&str>) -> Option<SuggestedReviewer> {
        Some(SuggestedReviewer {
            kind,
            thread_id: thread.map(str::to_owned),
        })
    }

    #[test]
    fn top_tier_never_offers_production() {
        assert_eq!(top_tier(Tier::Production), Tier::ExternalMessage);
        assert_eq!(top_tier(Tier::Commit), Tier::Commit);
        assert_eq!(top_tier(Tier::ReadOnly), Tier::ReadOnly);
    }

    #[test]
    fn agent_source_keeps_suggested_reviewer_without_tier() {
        let this = input_for(
            Tier::Merge,
            agent(ReviewerKind::Agent, None),
            ToThread::This,
            "T",
        );
        assert_eq!(this.assignee, Some(IntakeAssignee::ExistingThread));
        assert_eq!(this.assignee_thread_id.as_deref(), Some("T"));
        assert_eq!(this.reviewer_kind, Some(ReviewerKind::Agent));
        assert_eq!(this.reviewer_thread_id.as_deref(), Some(""));
        assert_eq!(this.max_tier, None);
        let new = input_for(
            Tier::Merge,
            agent(ReviewerKind::Human, Some("R")),
            ToThread::New,
            "T",
        );
        assert_eq!(new.assignee, Some(IntakeAssignee::NewThread));
        assert_eq!(new.assignee_thread_id, None);
        assert_eq!(new.reviewer_kind, Some(ReviewerKind::Human));
        assert_eq!(new.reviewer_thread_id, None);
        assert_eq!(new.max_tier, None);
    }

    #[test]
    fn external_handoff_caps_at_local_edit() {
        for to in [ToThread::This, ToThread::New] {
            let input = input_for(Tier::Merge, None, to, "T");
            assert_eq!(input.reviewer_kind, Some(ReviewerKind::Human));
            assert_eq!(input.max_tier, Some(Tier::LocalEdit));
            assert!(!input.allow_exec);
        }
        let low = input_for(Tier::ReadOnly, None, ToThread::New, "T");
        assert_eq!(low.max_tier, Some(Tier::ReadOnly));
    }

    #[test]
    fn to_self_is_human_review_at_source_cap() {
        for reviewer in [None, agent(ReviewerKind::Agent, Some("R"))] {
            let input = input_for(Tier::Merge, reviewer, ToThread::SelfUser, "T");
            assert_eq!(input.assignee, Some(IntakeAssignee::SelfUser));
            assert_eq!(input.assignee_thread_id, None);
            assert_eq!(input.reviewer_kind, Some(ReviewerKind::Human));
            assert_eq!(input.max_tier, Some(Tier::Merge));
        }
    }
}
