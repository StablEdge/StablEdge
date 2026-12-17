use super::fixtures::*;
use crate::issues::audit;
use crate::issues::codes::ReasonCode;
use crate::issues::gate::{self, owner_chain};
use crate::issues::mandate::{ActorKind, Policy};
use crate::issues::model::{IssueStatus, Outcome};
use crate::issues::recovery;
use crate::issues::review::{self, Reviewer};
use crate::issues::tier::Tier;
use crate::issues::{agent, delivery, rows};

fn check(
    conn: &rusqlite::Connection,
    chain: &[String],
    tier: Tier,
    policy: &Policy,
) -> Result<Vec<String>, (gate::Denied, Vec<String>)> {
    gate_check(conn, chain, tier, "git push", policy, NOW).unwrap()
}

#[test]
fn default_tier_denies_push_until_self_approves() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    // 默认只做到本地提交：提交放行，推送 / 开 PR 被拦。
    assert!(check(&conn, &mine(), Tier::Commit, &Policy::current()).is_ok());
    let (denied, touched) = check(&conn, &mine(), Tier::PushPr, &Policy::current()).unwrap_err();
    assert_eq!(denied.reason, ReasonCode::TierExceeded);
    assert_eq!(touched, vec![issue.id.clone()]);
    assert!(denied
        .message(Tier::PushPr)
        .contains("ISSUE_MANDATE_DENIED"));
    let record = rows::get(&conn, &issue.id, NOW).unwrap().record;
    assert_eq!(record.status, IssueStatus::AwaitingReview, "停在等我审");
    assert_eq!(record.escalation_tier, Some(Tier::PushPr));
    // 本人驳回：仍然推不了。
    review::decide_escalation(&mut conn, &issue.id, false, &Policy::current(), NOW).unwrap();
    assert!(check(&conn, &mine(), Tier::PushPr, &Policy::current()).is_err());
    // 再次被拦后本人批准，才放行；合并仍不在授权内。
    review::decide_escalation(&mut conn, &issue.id, true, &Policy::current(), NOW).unwrap();
    assert!(check(&conn, &mine(), Tier::PushPr, &Policy::current()).is_ok());
    assert!(check(&conn, &mine(), Tier::Merge, &Policy::current()).is_err());
}

#[test]
fn explicitly_chosen_push_tier_passes_without_extra_approval() {
    let (_dir, mut conn) = db();
    create_with(&mut conn, |i| tier(i, Tier::PushPr));
    assert!(check(&conn, &mine(), Tier::PushPr, &Policy::current()).is_ok());
}

#[test]
fn push_tier_merge_denied_and_escalated() {
    let (_dir, mut conn) = db();
    let issue = create_with(&mut conn, |i| tier(i, Tier::PushPr));
    assert!(check(&conn, &mine(), Tier::PushPr, &Policy::current()).is_ok());
    let (denied, touched) = check(&conn, &mine(), Tier::Merge, &Policy::current()).unwrap_err();
    assert_eq!(denied.reason, ReasonCode::TierExceeded);
    assert_eq!(touched, vec![issue.id.clone()]);
    assert_eq!(
        rows::get(&conn, &issue.id, NOW).unwrap().record.status,
        IssueStatus::AwaitingReview
    );
    assert!(audit::count(&conn, &issue.id, audit::KIND_ESCALATION).unwrap() >= 2);
    // 本人批准后再试就过了。
    review::decide_escalation(&mut conn, &issue.id, true, &Policy::current(), NOW).unwrap();
    assert!(check(&conn, &mine(), Tier::Merge, &Policy::current()).is_ok());
}

#[test]
fn commit_tier_blocks_push() {
    let (_dir, mut conn) = db();
    create_with(&mut conn, |i| tier(i, Tier::Commit));
    let (denied, _) = check(&conn, &mine(), Tier::PushPr, &Policy::current()).unwrap_err();
    assert_eq!(denied.reason, ReasonCode::TierExceeded);
}

#[test]
fn unrelated_threads_are_not_gated() {
    let (_dir, mut conn) = db();
    create_with(&mut conn, |i| tier(i, Tier::ReadOnly));
    let others = vec!["thread-plain".to_owned()];
    assert_eq!(
        check(&conn, &others, Tier::Merge, &Policy::current()),
        Ok(Vec::new())
    );
}

#[test]
fn subagent_inherits_parent_issue() {
    let (_dir, mut conn) = db();
    create_with(&mut conn, |i| tier(i, Tier::Commit));
    let chain = owner_chain(
        "worktree-abc",
        &parents(&[("worktree-abc", "thread-child"), ("thread-child", AGENT)]),
    );
    assert_eq!(chain, vec!["worktree-abc", "thread-child", AGENT]);
    assert!(check(&conn, &chain, Tier::PushPr, &Policy::current()).is_err());
    let looping = parents(&[("a", "b"), ("b", "a")]);
    assert_eq!(owner_chain("a", &looping), vec!["a", "b"]);
}

#[test]
fn policy_change_blocks_escalation_and_running_issue_only_gets_notice() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    loop {
        let claim = delivery::claim(&mut conn, AGENT, NOW).unwrap();
        let Some(id) = claim.claim_id else { break };
        delivery::settle(&mut conn, &id, true, NOW).unwrap();
    }
    // 第一次只记下版本。
    assert!(
        recovery::notify_policy_change(&conn, &Policy::current(), NOW)
            .unwrap()
            .is_empty()
    );
    let mut changed = Policy::current();
    changed.source_caps = vec![(ActorKind::SelfUser, Tier::Merge)];
    let notified = recovery::notify_policy_change(&conn, &changed, NOW).unwrap();
    assert_eq!(notified.len(), 1);
    let record = rows::get(&conn, &issue.id, NOW).unwrap().record;
    assert_eq!(
        record.phase,
        crate::issues::model::Phase::Open,
        "运行中的任务只收到通知"
    );
    let claim = delivery::claim(&mut conn, AGENT, NOW).unwrap();
    assert!(claim.content.contains("kind=policy_changed"));
    let (denied, _) = check(&conn, &mine(), Tier::PushPr, &changed).unwrap_err();
    assert_eq!(denied.reason, ReasonCode::PolicyChanged);
    assert!(
        crate::issues::mandate::latest(&conn, &issue.id)
            .unwrap()
            .unwrap()
            .revoked
    );
}

#[test]
fn agent_review_cannot_merge_beyond_tier() {
    let (_dir, mut conn) = db();
    let issue = create_with(&mut conn, |i| {
        agent_review(i);
        i.merge_on_accept = true;
    });
    agent::submit(&mut conn, &mine(), &issue.id, "", NOW).unwrap();
    let record = agent::review(
        &mut conn,
        &[REVIEWER.to_owned()],
        &issue.id,
        true,
        "",
        &Policy::current(),
        NOW,
    )
    .unwrap();
    assert_eq!(
        record.status,
        IssueStatus::AwaitingReview,
        "档位不够转等我审"
    );
    assert_eq!(record.escalation_tier, Some(Tier::Merge));
    review::decide_escalation(&mut conn, &issue.id, true, &Policy::current(), NOW).unwrap();
    assert!(check(&conn, &mine(), Tier::Merge, &Policy::current()).is_ok());
}

#[test]
fn human_accept_with_merge_grants_merge() {
    let (_dir, mut conn) = db();
    let issue = create_with(&mut conn, |i| i.merge_on_accept = true);
    agent::submit(&mut conn, &mine(), &issue.id, "", NOW).unwrap();
    review::review(
        &mut conn,
        &issue.id,
        &Reviewer::SelfUser,
        true,
        "",
        &Policy::current(),
        NOW,
    )
    .unwrap();
    assert!(check(&conn, &mine(), Tier::Merge, &Policy::current()).is_ok());
    let record = rows::get(&conn, &issue.id, NOW).unwrap().record;
    assert_ne!(record.status, IssueStatus::AwaitingReview);
    // 合完由本人结束。
    crate::issues::lifecycle::close(&mut conn, &issue.id, Outcome::Merged, "", NOW).unwrap();
}

#[test]
fn production_never_passes() {
    let (_dir, mut conn) = db();
    create_with(&mut conn, |i| tier(i, Tier::ExternalMessage));
    let (denied, _) = check(&conn, &mine(), Tier::Production, &Policy::current()).unwrap_err();
    assert_eq!(denied.reason, ReasonCode::NeverGrantable);
}
