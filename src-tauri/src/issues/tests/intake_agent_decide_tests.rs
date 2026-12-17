//! Agent 新建待办（Q98）的决定侧：接入（按建议 / 改负责人）、授权 actor 记为发起的 Agent、
//! 拒绝通知发到来源对话、投递只放行本人接入过的 Agent 待办。

use super::fixtures::{db, NOW};
use super::intake_agent_fixtures::*;
use super::intake_fixtures::ALICE;
use crate::issues::codes::{ISSUE_ACTOR_NOT_SELF, ISSUE_INVALID_INPUT};
use crate::issues::delivery;
use crate::issues::intake::agent;
use crate::issues::intake::agent_constants::AGENT_NOTICE_FROM_TITLE;
use crate::issues::intake::agent_types::IntakeAssignee;
use crate::issues::intake::store;
use crate::issues::intake::types::{IntakeAcceptInput, IntakeSource, IntakeState};
use crate::issues::intake::{agent_accept, agent_notice, decide, reply_queue};
use crate::issues::mandate::{self, Actor, Policy};
use crate::issues::model::{AssigneeKind, DeliveryKind, IssueSource};
use crate::issues::rows;
use crate::issues::tier::Tier;
use crate::peer::types::MESSAGE_ID_PREFIX;
use crate::storage::db::peer_message;

fn pick(assignee: IntakeAssignee, thread: Option<&str>) -> IntakeAcceptInput {
    IntakeAcceptInput {
        assignee: Some(assignee),
        assignee_thread_id: thread.map(str::to_owned),
        ..IntakeAcceptInput::default()
    }
}

fn state(conn: &rusqlite::Connection, id: &str) -> IntakeState {
    store::get(conn, id).unwrap().item.state
}

#[test]
fn accept_with_suggestion_dispatches_under_agent_mandate() {
    let (_d, mut conn) = db();
    let (_u, users) = user_db();
    let id = created(&mut conn, &users, todo(suggest_peer));
    let issue_id = accept(&mut conn, &id, &IntakeAcceptInput::default(), None);
    let record = rows::get(&conn, &issue_id, NOW).unwrap().record;
    assert_eq!(record.source, IssueSource::Agent.as_str());
    assert_eq!(record.assignee_kind, AssigneeKind::Agent);
    assert_eq!(record.assignee_thread_id.as_deref(), Some(PEER));
    assert_eq!(record.description, "登录失败分支没覆盖");
    assert_eq!(record.acceptance, "单测通过");
    let grant = mandate::latest(&conn, &issue_id).unwrap().unwrap();
    assert_eq!(grant.actor, agent_actor());
    assert!(!grant.explicit);
    assert!(grant.max_tier <= Tier::Commit);
    let row = store::get(&conn, &id).unwrap();
    assert_eq!(row.item.state, IntakeState::Accepted);
    assert_eq!(row.item.issue_id.as_deref(), Some(issue_id.as_str()));
    let claim = delivery::claim(&mut conn, PEER, NOW).unwrap();
    assert!(claim.content.contains("来源=Agent 建议"));
    assert!(claim.content.contains(&format!("issue={issue_id}")));
}

#[test]
fn accept_can_change_assignee_but_actor_stays_the_agent() {
    let (_d, mut conn) = db();
    let (_u, users) = user_db();
    let to_other = created(&mut conn, &users, todo(suggest_peer));
    let other = pick(IntakeAssignee::ExistingThread, Some(PEER_2));
    let issue = accept(&mut conn, &to_other, &other, None);
    let record = rows::get(&conn, &issue, NOW).unwrap().record;
    assert_eq!(record.assignee_thread_id.as_deref(), Some(PEER_2));
    let grant = mandate::latest(&conn, &issue).unwrap().unwrap();
    assert_eq!(grant.actor, agent_actor());
    let pending = |conn: &mut rusqlite::Connection, thread: &str| {
        delivery::claim(conn, thread, NOW)
            .unwrap()
            .claim_id
            .is_some()
    };
    assert!(!pending(&mut conn, PEER));
    assert!(pending(&mut conn, PEER_2));

    let to_self = created(&mut conn, &users, todo(suggest_peer));
    let mine = pick(IntakeAssignee::SelfUser, None);
    let issue = accept(&mut conn, &to_self, &mine, None);
    let record = rows::get(&conn, &issue, NOW).unwrap().record;
    assert_eq!(record.assignee_kind, AssigneeKind::SelfUser);
    assert_eq!(record.assignee_thread_id, None);

    let to_new = created(&mut conn, &users, todo(suggest_peer));
    let fresh = pick(IntakeAssignee::NewThread, None);
    let issue = accept(&mut conn, &to_new, &fresh, Some(NEW_THREAD));
    let record = rows::get(&conn, &issue, NOW).unwrap().record;
    assert_eq!(record.assignee_thread_id.as_deref(), Some(NEW_THREAD));
}

#[test]
fn accept_rejects_changed_existing_thread_without_id() {
    let (_d, mut conn) = db();
    let (_u, users) = user_db();
    let id = created(&mut conn, &users, todo(suggest_peer));
    let missing = pick(IntakeAssignee::ExistingThread, None);
    let err =
        agent_accept::accept(&mut conn, &id, &missing, None, &Policy::current(), NOW).unwrap_err();
    assert_eq!(err.code, ISSUE_INVALID_INPUT);
    assert_eq!(state(&conn, &id), IntakeState::Pending);
}

#[test]
fn new_thread_without_host_thread_fails_and_stays_pending() {
    let (_d, mut conn) = db();
    let (_u, users) = user_db();
    let id = created(&mut conn, &users, todo(|_| {}));
    let err = decide::accept(
        &mut conn,
        &id,
        &IntakeAcceptInput::default(),
        decide::Decider::SelfUser,
        &Policy::current(),
        NOW,
    )
    .unwrap_err();
    assert_eq!(err.code, ISSUE_INVALID_INPUT);
    assert_eq!(state(&conn, &id), IntakeState::Pending);
}

#[test]
fn reject_notifies_the_origin_thread_not_the_assignee() {
    let (_d, mut conn) = db();
    let (_u, users) = user_db();
    let id = created(&mut conn, &users, todo(suggest_peer));
    let effect_id = decide::reject(&mut conn, &id, "已经有人在做", NOW).unwrap();
    assert!(effect_id.is_some());
    let effects = reply_queue::claim_due(&mut conn, NOW, 16).unwrap();
    assert_eq!(effects.len(), 1);
    let effect = &effects[0];
    assert_eq!(effect.source, IntakeSource::Agent);
    assert_eq!(effect.target, ORIGIN);
    assert!(effect.body.contains("补登录页单测"));
    assert!(effect.body.contains("已经有人在做"));

    let write = || agent_notice::write(&users, &effect.id, &effect.target, &effect.body, NOW);
    assert!(write().unwrap());
    assert!(!write().unwrap());
    let count = |thread: &str| -> i64 {
        users
            .query_row(
                "SELECT COUNT(*) FROM peer_message WHERE to_thread_id = ?1",
                [thread],
                |row| row.get(0),
            )
            .unwrap()
    };
    assert_eq!((count(ORIGIN), count(PEER)), (1, 0));
    let key: String = effect.id.chars().filter(|c| *c != '-').collect();
    let message = peer_message::get(&users, &format!("{MESSAGE_ID_PREFIX}{key}"))
        .unwrap()
        .unwrap();
    assert_eq!(message.from_title, AGENT_NOTICE_FROM_TITLE);
    assert_eq!(message.from_workspace_uuid.as_deref(), Some(WORKSPACE));
    assert!(agent_notice::write(&users, "effect-x", SUBAGENT, "b", NOW).is_err());

    let rejected = agent::rejected_for(&conn, &chain(ORIGIN)).unwrap();
    assert_eq!(rejected.len(), 1);
    assert_eq!(rejected[0].intake_id, id);
    assert_eq!(rejected[0].reason, "已经有人在做");
    let receipt = agent::create(
        &mut conn,
        &users,
        &chain(ORIGIN),
        &todo(|_| {}),
        &Policy::current(),
        NOW,
    )
    .unwrap();
    assert_eq!(receipt.rejected.len(), 1);
}

#[test]
fn delivery_refuses_unaccepted_agent_and_external_actors() {
    let (_d, mut conn) = db();
    let (_u, users) = user_db();
    let id = created(&mut conn, &users, todo(suggest_peer));
    let issue = accept(&mut conn, &id, &IntakeAcceptInput::default(), None);
    let forged = [
        Actor::SourcePerson(format!("agent/{PEER}")),
        Actor::SourcePerson("agent/".into()),
        Actor::SourcePerson(format!("github/{ALICE}")),
        Actor::SourcePerson(ALICE.into()),
    ];
    for actor in forged {
        let err = delivery::enqueue(&conn, &actor, &issue, PEER, DeliveryKind::Initial, "x", NOW)
            .unwrap_err();
        assert_eq!(err.code, ISSUE_ACTOR_NOT_SELF, "{actor:?}");
    }
    assert!(agent_accept::may_deliver(&conn, &agent_actor(), &issue).unwrap());
}
