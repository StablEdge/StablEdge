//! 外部来源交给 Agent（Q175-D5 / Q179）的纯判定：能不能交、档位封顶、交给哪个对话、验收人。
//! 不碰库；落库与投递在 [`super::external_accept`]。

use super::agent_types::IntakeAssignee;
use super::decide::Decider;
use super::handoff_constants::{
    EXTERNAL_HANDOFF_CAP, HANDOFF_DENIED_MESSAGE, HANDOFF_EXISTING_THREAD_FIELD,
    HANDOFF_NEW_THREAD_FIELD, HANDOFF_NEW_THREAD_MESSAGE, HANDOFF_REVIEWER_MESSAGE,
    HANDOFF_SOURCES,
};
use super::types::{IntakeAcceptInput, IntakeSource};
use crate::issues::codes::{
    IssueError, IssueResult, ISSUE_INVALID_INPUT, ISSUE_TIER_NOT_GRANTABLE,
};
use crate::issues::model::ReviewerKind;
use crate::issues::tier::Tier;
use crate::issues::validate;

/// 本人这次接入是否要交给 Agent（负责人不是自己）。没传负责人按交给自己处理。
pub fn wants_handoff(input: &IntakeAcceptInput) -> bool {
    input
        .assignee
        .is_some_and(|assignee| assignee != IntakeAssignee::SelfUser)
}

/// 来源层面能不能交给 Agent：在 [`HANDOFF_SOURCES`] 里，且不是带 `trigger_ref` 的同事请求。
/// 界面上「交给 Agent」的可见性也按它算（`IntakeItem.handoff_allowed`）。
pub fn handoff_allowed(source: IntakeSource, has_trigger_ref: bool) -> bool {
    HANDOFF_SOURCES.contains(&source) && !has_trigger_ref
}

/// 这次接入能不能交给 Agent：来源允许，且是本人在界面上点的。
pub fn may_handoff(source: IntakeSource, has_trigger_ref: bool, decider: Decider) -> bool {
    decider == Decider::SelfUser && handoff_allowed(source, has_trigger_ref)
}

/// 任务来源（`IssueRecord.source`）是不是可交接的外部来源；投递前缀据此标明「来源=外部消息」。
pub fn is_handoff_issue_source(source: &str) -> bool {
    HANDOFF_SOURCES
        .iter()
        .any(|s| s.issue_source().as_str() == source)
}

/// 交给 Agent 时的档位上限：min(来源上限, [`EXTERNAL_HANDOFF_CAP`])。
pub fn handoff_cap(source_cap: Tier) -> Tier {
    source_cap.min(EXTERNAL_HANDOFF_CAP)
}

/// 交给 Agent 时的档位：没选取上限；超过上限报错。
pub fn handoff_tier(chosen: Option<Tier>, source_cap: Tier) -> IssueResult<Tier> {
    let cap = handoff_cap(source_cap);
    let tier = chosen.unwrap_or(cap);
    if tier > cap {
        return Err(IssueError::new(
            ISSUE_TIER_NOT_GRANTABLE,
            format!("外部来源交给 Agent 最多只能授予 {}", cap.as_str()),
        ));
    }
    Ok(tier)
}

/// 交给哪个对话。`new_thread` 是命令层为「新开对话」建好的对话。
pub fn handoff_thread(input: &IntakeAcceptInput, new_thread: Option<&str>) -> IssueResult<String> {
    match input.assignee {
        Some(IntakeAssignee::NewThread) => validate::id(
            HANDOFF_NEW_THREAD_FIELD,
            new_thread
                .ok_or_else(|| IssueError::new(ISSUE_INVALID_INPUT, HANDOFF_NEW_THREAD_MESSAGE))?,
        ),
        Some(IntakeAssignee::ExistingThread) => validate::id(
            HANDOFF_EXISTING_THREAD_FIELD,
            input.assignee_thread_id.as_deref().unwrap_or_default(),
        ),
        Some(IntakeAssignee::SelfUser) | None => {
            Err(IssueError::new(ISSUE_INVALID_INPUT, HANDOFF_DENIED_MESSAGE))
        }
    }
}

/// 外部来源交给 Agent 时验收人只能是本人。
pub fn reviewer_is_human(input: &IntakeAcceptInput) -> IssueResult<()> {
    match input.reviewer_kind {
        None | Some(ReviewerKind::Human) => Ok(()),
        Some(ReviewerKind::Agent) => Err(IssueError::new(
            ISSUE_INVALID_INPUT,
            HANDOFF_REVIEWER_MESSAGE,
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with(assignee: Option<IntakeAssignee>) -> IntakeAcceptInput {
        IntakeAcceptInput {
            assignee,
            ..IntakeAcceptInput::default()
        }
    }

    #[test]
    fn wants_handoff_only_for_agent_assignees() {
        assert!(!wants_handoff(&with(None)));
        assert!(!wants_handoff(&with(Some(IntakeAssignee::SelfUser))));
        assert!(wants_handoff(&with(Some(IntakeAssignee::NewThread))));
        assert!(wants_handoff(&with(Some(IntakeAssignee::ExistingThread))));
    }

    #[test]
    fn handoff_allowed_excludes_team_agent_and_trigger_ref() {
        for source in HANDOFF_SOURCES {
            assert!(handoff_allowed(*source, false), "{source:?}");
            assert!(!handoff_allowed(*source, true), "{source:?}");
        }
        assert!(!handoff_allowed(IntakeSource::Team, false));
        assert!(!handoff_allowed(IntakeSource::Agent, false));
    }

    #[test]
    fn may_handoff_requires_self_decider() {
        assert!(may_handoff(IntakeSource::Github, false, Decider::SelfUser));
        assert!(!may_handoff(IntakeSource::Github, false, Decider::Auto));
        assert!(!may_handoff(IntakeSource::Team, false, Decider::SelfUser));
        assert!(!may_handoff(
            IntakeSource::Colleague,
            true,
            Decider::SelfUser
        ));
    }

    #[test]
    fn issue_source_mapping_matches_handoff_sources() {
        for source in ["github", "feishu", "feishu_project", "colleague"] {
            assert!(is_handoff_issue_source(source), "{source}");
        }
        for source in ["team", "agent", "manual", "selection", "system_reminder"] {
            assert!(!is_handoff_issue_source(source), "{source}");
        }
    }

    #[test]
    fn handoff_tier_is_capped_at_local_edit() {
        assert_eq!(handoff_cap(Tier::Commit), EXTERNAL_HANDOFF_CAP);
        assert_eq!(handoff_cap(Tier::ReadOnly), Tier::ReadOnly);
        assert_eq!(
            handoff_tier(None, Tier::Commit).unwrap(),
            EXTERNAL_HANDOFF_CAP
        );
        assert_eq!(handoff_tier(None, Tier::ReadOnly).unwrap(), Tier::ReadOnly);
        assert_eq!(
            handoff_tier(Some(Tier::ReadOnly), Tier::Commit).unwrap(),
            Tier::ReadOnly
        );
        for over in [Tier::Commit, Tier::PushPr, Tier::ExternalMessage] {
            let err = handoff_tier(Some(over), Tier::Commit).unwrap_err();
            assert_eq!(err.code, ISSUE_TIER_NOT_GRANTABLE);
        }
    }

    #[test]
    fn handoff_thread_needs_a_thread() {
        let mut input = with(Some(IntakeAssignee::NewThread));
        assert_eq!(handoff_thread(&input, Some("t-new")).unwrap(), "t-new");
        assert_eq!(
            handoff_thread(&input, None).unwrap_err().code,
            ISSUE_INVALID_INPUT
        );
        input.assignee = Some(IntakeAssignee::ExistingThread);
        assert_eq!(
            handoff_thread(&input, None).unwrap_err().code,
            ISSUE_INVALID_INPUT
        );
        input.assignee_thread_id = Some("t-old".into());
        assert_eq!(handoff_thread(&input, None).unwrap(), "t-old");
        input.assignee = Some(IntakeAssignee::SelfUser);
        assert!(handoff_thread(&input, Some("t-new")).is_err());
    }

    #[test]
    fn reviewer_must_be_human() {
        let mut input = with(Some(IntakeAssignee::NewThread));
        assert!(reviewer_is_human(&input).is_ok());
        input.reviewer_kind = Some(ReviewerKind::Agent);
        assert_eq!(
            reviewer_is_human(&input).unwrap_err().code,
            ISSUE_INVALID_INPUT
        );
    }
}
