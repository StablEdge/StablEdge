//! Agent 新建待办（Q98）的新建侧：落进待接入、来源对话归属、限速、负责人 / 验收人建议校验、
//! 外部触发冒充不了 Agent 来源。

use super::fixtures::{db, NOW};
use super::intake_agent_fixtures::*;
use super::intake_fixtures::{save, settings_with, submit, trigger};
use crate::issues::codes::{
    ISSUE_INTAKE_RATE_LIMITED, ISSUE_INVALID_INPUT, ISSUE_REVIEWER_IS_ASSIGNEE,
};
use crate::issues::intake::agent::{self, thread_key};
use crate::issues::intake::agent_constants::{AGENT_CREATE_MAX_PER_WINDOW, AGENT_CREATE_WINDOW_MS};
use crate::issues::intake::agent_types::IntakeAssignee;
use crate::issues::intake::store::{self, event_kind};
use crate::issues::intake::types::{
    FilterReason, IntakeMode, IntakeOutcome, IntakeSource, IntakeState, IntakeStrength, JudgeState,
};
use crate::issues::mandate::Policy;
use crate::issues::model::ReviewerKind;
use crate::issues::tier::Tier;

#[test]
fn create_queues_a_pending_agent_intake_without_judging() {
    let (_d, mut conn) = db();
    let (_u, users) = user_db();
    let receipt = agent::create(
        &mut conn,
        &users,
        &chain(ORIGIN),
        &todo(|_| {}),
        &Policy::current(),
        NOW,
    )
    .unwrap();
    assert_eq!(receipt.state, IntakeState::Pending.as_str());
    assert_eq!(receipt.origin_thread_id, ORIGIN);
    assert!(receipt.rejected.is_empty());
    let row = store::get(&conn, &receipt.intake_id).unwrap();
    assert_eq!(row.item.source, IntakeSource::Agent);
    assert_eq!(row.item.strength, IntakeStrength::Inferred);
    assert_eq!(row.item.judge_state, JudgeState::Done);
    assert_eq!(row.item.cap_tier, Tier::Commit);
    assert_eq!(row.item.external_thread_id, thread_key(ORIGIN));
    assert_eq!(row.reply_to.as_deref(), Some(ORIGIN));
    let agent = row.item.agent.unwrap();
    assert_eq!(agent.origin_thread_id, ORIGIN);
    assert_eq!(agent.origin_workspace_uuid.as_deref(), Some(WORKSPACE));
    assert_eq!(agent.assignee, IntakeAssignee::NewThread);
    assert_eq!(agent.assignee_thread_id, None);
    assert_eq!(agent.reviewer_kind, ReviewerKind::Human);
    assert_eq!(agent.priority, 2);
    let queued = store::count_events(&conn, &receipt.intake_id, event_kind::QUEUED).unwrap();
    assert_eq!(queued, 1);
}

#[test]
fn existing_thread_suggestion_is_kept_apart_from_origin() {
    let (_d, mut conn) = db();
    let (_u, users) = user_db();
    let id = created(&mut conn, &users, todo(suggest_peer));
    let agent = store::get(&conn, &id).unwrap().item.agent.unwrap();
    assert_eq!(agent.origin_thread_id, ORIGIN);
    assert_eq!(agent.assignee, IntakeAssignee::ExistingThread);
    assert_eq!(agent.assignee_thread_id.as_deref(), Some(PEER));
}

#[test]
fn subagent_caller_is_attributed_to_its_visible_parent() {
    let (_d, mut conn) = db();
    let (_u, users) = user_db();
    let policy = Policy::current();
    let caller = vec![SUBAGENT.to_owned(), ORIGIN.to_owned()];
    let receipt = agent::create(&mut conn, &users, &caller, &todo(|_| {}), &policy, NOW).unwrap();
    assert_eq!(receipt.origin_thread_id, ORIGIN);
    let only_hidden = chain(SUBAGENT);
    let err =
        agent::create(&mut conn, &users, &only_hidden, &todo(|_| {}), &policy, NOW).unwrap_err();
    assert_eq!(err.code, ISSUE_INVALID_INPUT);
}

#[test]
fn same_thread_is_rate_limited_within_window() {
    let (_d, mut conn) = db();
    let (_u, users) = user_db();
    for _ in 0..AGENT_CREATE_MAX_PER_WINDOW {
        created(&mut conn, &users, todo(|_| {}));
    }
    let input = todo(|_| {});
    assert_eq!(
        try_create(&mut conn, &users, &input, NOW),
        Err(ISSUE_INTAKE_RATE_LIMITED)
    );
    assert!(try_create(&mut conn, &users, &input, NOW + AGENT_CREATE_WINDOW_MS).is_ok());
}

#[test]
fn missing_or_bad_fields_are_invalid_input() {
    let (_d, mut conn) = db();
    let (_u, users) = user_db();
    let existing = |id: Option<&str>| {
        todo(|t| {
            t.assignee = Some(IntakeAssignee::ExistingThread);
            t.assignee_thread_id = id.map(str::to_owned);
        })
    };
    let cases = [
        todo(|t| t.title = "  ".into()),
        todo(|t| t.priority = Some(9)),
        existing(None),
        existing(Some(" ")),
        existing(Some("thread-missing")),
        existing(Some(OTHER_PROJECT)),
        existing(Some(SUBAGENT)),
        todo(|t| t.reviewer = Some(ReviewerKind::Agent)),
    ];
    for input in cases {
        assert_eq!(
            try_create(&mut conn, &users, &input, NOW),
            Err(ISSUE_INVALID_INPUT),
            "{input:?}"
        );
    }
    let same = todo(|t| {
        suggest_peer(t);
        t.reviewer = Some(ReviewerKind::Agent);
        t.reviewer_thread_id = Some(PEER.into());
    });
    assert_eq!(
        try_create(&mut conn, &users, &same, NOW),
        Err(ISSUE_REVIEWER_IS_ASSIGNEE)
    );
}

#[test]
fn external_trigger_cannot_claim_agent_source() {
    let (_d, mut conn) = db();
    save(&conn, &settings_with(IntakeMode::Observe));
    let mut t = trigger(IntakeStrength::Inferred);
    t.source = IntakeSource::Agent;
    match submit(&mut conn, false, t) {
        IntakeOutcome::Filtered { reason } => assert_eq!(reason, FilterReason::Invalid),
        other => panic!("期望被挡，实际 {other:?}"),
    }
}
