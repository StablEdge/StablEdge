//! Q196：外部交接任务的越档批准只放行那一次。gate 层：批准一次放行一次，第二次重新拦下、转「等我审」、
//! 写审计；换任务 / 换档位 / 换命令参数都不放行；重新打开库不复活；本人任务不变；只有本人命令能批。

use super::fixtures::{create, db, gate_check, mine, NOW};
use super::intake_fixtures::{queued_id, save, settings_with, submit, trigger};
use crate::issues::audit;
use crate::issues::gate::GateOutcome;
use crate::issues::intake::agent_types::IntakeAssignee;
use crate::issues::intake::decide::{self, Decider};
use crate::issues::intake::types::{IntakeAcceptInput, IntakeMode, IntakeStrength};
use crate::issues::mandate::{self, Policy};
use crate::issues::model::IssueStatus;
use crate::issues::tier::Tier;
use crate::issues::{one_shot, review, rows, store};
use rusqlite::Connection;

const PUSH: &str = "git push origin main";

/// 观察模式下入列一条 GitHub 待接入，本人接入并交给 [`super::fixtures::AGENT`]，档位 `tier`。
/// 每次换一条评论 id，同一个库里可以建多条。
pub fn handoff_with(conn: &mut Connection, tier: Tier, comment: &str) -> String {
    save(conn, &settings_with(IntakeMode::Observe));
    let mut t = trigger(IntakeStrength::Explicit);
    t.comment_id = comment.into();
    let id = queued_id(submit(conn, false, t));
    let input = IntakeAcceptInput {
        assignee: Some(IntakeAssignee::ExistingThread),
        assignee_thread_id: Some(super::fixtures::AGENT.into()),
        max_tier: Some(tier),
        ..IntakeAcceptInput::default()
    };
    decide::accept(
        conn,
        &id,
        &input,
        Decider::SelfUser,
        &Policy::current(),
        NOW,
    )
    .unwrap()
}

pub fn handoff(conn: &mut Connection) -> String {
    handoff_with(conn, Tier::LocalEdit, "1")
}

pub fn approve(conn: &mut Connection, issue_id: &str) {
    review::decide_escalation(conn, issue_id, true, &Policy::current(), NOW).unwrap();
}

fn check(conn: &Connection, tier: Tier, detail: &str) -> GateOutcome {
    gate_check(conn, &mine(), tier, detail, &Policy::current(), NOW).unwrap()
}

fn escalations(conn: &Connection, issue_id: &str) -> i64 {
    audit::count(conn, issue_id, audit::KIND_ESCALATION).unwrap()
}

#[test]
fn approval_passes_once_then_blocks_and_audits_again() {
    let (_dir, mut conn) = db();
    let issue_id = handoff(&mut conn);
    let before = mandate::latest(&conn, &issue_id).unwrap().unwrap();
    assert!(check(&conn, Tier::PushPr, PUSH).is_err());
    approve(&mut conn, &issue_id);
    let after = mandate::latest(&conn, &issue_id).unwrap().unwrap();
    assert_eq!(after, before, "批准不补签授权");
    assert_eq!(after.max_tier, Tier::LocalEdit);
    assert_eq!(
        audit::count(&conn, &issue_id, audit::KIND_ONE_SHOT_GRANTED).unwrap(),
        1
    );

    let first = escalations(&conn, &issue_id);
    assert!(check(&conn, Tier::PushPr, PUSH).is_ok(), "批准后放行一次");
    assert_eq!(
        audit::count(&conn, &issue_id, audit::KIND_ONE_SHOT_CONSUMED).unwrap(),
        1
    );
    let record = rows::get(&conn, &issue_id, NOW).unwrap().record;
    assert_eq!(record.escalation_tier, None, "放行的那次不转「等我审」");

    let (denied, touched) = check(&conn, Tier::PushPr, PUSH).unwrap_err();
    assert_eq!(denied.issue_id, issue_id);
    assert_eq!(touched, vec![issue_id.clone()]);
    let record = rows::get(&conn, &issue_id, NOW).unwrap().record;
    assert_eq!(record.status, IssueStatus::AwaitingReview, "第二次重新待批");
    assert_eq!(record.escalation_tier, Some(Tier::PushPr));
    assert!(escalations(&conn, &issue_id) > first, "第二次写审计");
}

#[test]
fn other_issue_tier_or_arguments_are_not_admitted() {
    let (_dir, mut conn) = db();
    let issue_id = handoff(&mut conn);
    assert!(check(&conn, Tier::PushPr, PUSH).is_err());
    approve(&mut conn, &issue_id);
    for (tier, detail) in [
        (Tier::PushPr, "git push origin dev"),
        (Tier::PushPr, "git push --force origin main"),
        (Tier::Merge, PUSH),
        (Tier::Commit, PUSH),
    ] {
        assert!(check(&conn, tier, detail).is_err(), "{tier:?} {detail}");
        // 拦下后转「等我审」；这一轮不消费，原放行仍是最近一条。
        assert_eq!(
            audit::count(&conn, &issue_id, audit::KIND_ONE_SHOT_CONSUMED).unwrap(),
            0
        );
    }
    // 归一化后相同（只差空白）的命令仍是同一次。
    assert!(check(&conn, Tier::PushPr, "  git  push origin\tmain ").is_ok());

    // 换任务：另一条外部交接任务用不了这条放行。
    let other = handoff_with(&mut conn, Tier::LocalEdit, "2");
    assert_ne!(other, issue_id);
    let held = one_shot::admits(
        &conn,
        &other,
        Tier::PushPr,
        PUSH,
        crate::issues::codes::ReasonCode::TierExceeded,
        &[],
    )
    .unwrap();
    assert_eq!(held, None);
}

/// 链上有两条任务时，一条凭放行通过、另一条被拦：整次被拦，放行不消费。
#[test]
fn denied_round_does_not_consume() {
    let (_dir, mut conn) = db();
    let issue_id = handoff(&mut conn);
    assert!(check(&conn, Tier::PushPr, PUSH).is_err());
    approve(&mut conn, &issue_id);
    let plain = create(&mut conn);
    assert!(
        check(&conn, Tier::PushPr, PUSH).is_err(),
        "本人任务默认档不到推送"
    );
    let consumed = audit::count(&conn, &issue_id, audit::KIND_ONE_SHOT_CONSUMED).unwrap();
    assert_eq!(consumed, 0);
    let record = rows::get(&conn, &plain.id, NOW).unwrap().record;
    assert_eq!(record.escalation_tier, Some(Tier::PushPr));
}

#[test]
fn reopening_the_store_does_not_revive_a_used_pass() {
    let (dir, mut conn) = db();
    let issue_id = handoff(&mut conn);
    assert!(check(&conn, Tier::Commit, PUSH).is_err());
    approve(&mut conn, &issue_id);
    drop(conn);
    let conn = store::open(dir.path()).unwrap();
    assert!(
        check(&conn, Tier::Commit, PUSH).is_ok(),
        "未用的放行跨重开仍在"
    );
    drop(conn);
    let conn = store::open(dir.path()).unwrap();
    assert!(
        check(&conn, Tier::Commit, PUSH).is_err(),
        "用掉的放行重开后不复活"
    );
}

/// 放行记录只追加：触发器挡住改写与删除，无法把消费记录抹掉。
#[test]
fn pass_records_are_append_only() {
    let (_dir, mut conn) = db();
    let issue_id = handoff(&mut conn);
    assert!(check(&conn, Tier::Commit, PUSH).is_err());
    approve(&mut conn, &issue_id);
    assert!(check(&conn, Tier::Commit, PUSH).is_ok());
    let kind = audit::KIND_ONE_SHOT_CONSUMED;
    let delete = conn.execute("DELETE FROM issue_audit WHERE kind = ?1", [kind]);
    assert!(delete.is_err());
    let update = conn.execute("UPDATE issue_audit SET kind = 'x' WHERE kind = ?1", [kind]);
    assert!(update.is_err());
}

/// 本人任务：批准仍补签授权，之后同档动作一直放行，不写一次性放行。
#[test]
fn self_dispatched_issue_keeps_mandate_approval() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    assert!(check(&conn, Tier::PushPr, PUSH).is_err());
    approve(&mut conn, &issue.id);
    for _ in 0..2 {
        assert!(check(&conn, Tier::PushPr, PUSH).is_ok());
    }
    let latest = mandate::latest(&conn, &issue.id).unwrap().unwrap();
    assert_eq!(latest.max_tier, Tier::PushPr);
    let granted = audit::count(&conn, &issue.id, audit::KIND_ONE_SHOT_GRANTED).unwrap();
    assert_eq!(granted, 0);
}

/// 驳回不发放行；改生产永不放行。
#[test]
fn denial_and_production_never_pass() {
    let (_dir, mut conn) = db();
    let issue_id = handoff(&mut conn);
    assert!(check(&conn, Tier::Commit, PUSH).is_err());
    review::decide_escalation(&mut conn, &issue_id, false, &Policy::current(), NOW).unwrap();
    assert!(check(&conn, Tier::Commit, PUSH).is_err());
    assert_eq!(
        audit::count(&conn, &issue_id, audit::KIND_ONE_SHOT_GRANTED).unwrap(),
        0
    );
    assert!(check(&conn, Tier::Production, PUSH).is_err());
    assert!(
        review::decide_escalation(&mut conn, &issue_id, true, &Policy::current(), NOW).is_err()
    );
    assert!(check(&conn, Tier::Production, PUSH).is_err());
}
