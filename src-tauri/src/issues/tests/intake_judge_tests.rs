//! 第二层研判：结论校验（规则恰好一次、证据须在原文）、三种模式、线程租约、接入授权。

use super::fixtures::{db, NOW};
use super::intake_fixtures::*;
use crate::issues::intake::constants::{JUDGE_LEASE_MS, RULES, RULE_FEASIBLE};
use crate::issues::intake::decide::{self, Decider};
use crate::issues::intake::flow::{apply_judgement, JudgeEffect};
use crate::issues::intake::judge::{self, validate, RawVerdict};
use crate::issues::intake::judge_client::JudgeError;
use crate::issues::intake::store::{self, event_kind};
use crate::issues::intake::types::{
    IntakeAcceptInput, IntakeMode, IntakeSource, IntakeState, IntakeStrength, IntakeSuggestion,
    JudgeState,
};
use crate::issues::mandate::{self, Actor, Policy};
use crate::issues::tier::Tier;
use rusqlite::Connection;

fn judge_one(
    conn: &mut Connection,
    id: &str,
    raw: Result<judge::RawJudgement, JudgeError>,
) -> JudgeEffect {
    let claimed = judge::claim(conn, NOW, 8).unwrap();
    assert!(claimed.contains(&id.to_owned()));
    apply_judgement(conn, id, raw, &Policy::current(), NOW).unwrap()
}

#[test]
fn every_rule_must_be_judged_exactly_once() {
    let mut missing = accept_all();
    missing.verdicts.retain(|v| v.rule != RULE_FEASIBLE);
    assert!(validate(&missing, BODY).is_err());
    let mut doubled = accept_all();
    doubled.verdicts.push(doubled.verdicts[0].clone());
    assert!(validate(&doubled, BODY).is_err());
    let ok = validate(&accept_all(), BODY).unwrap();
    assert_eq!(ok.suggestion, IntakeSuggestion::Accept);
    assert_eq!(ok.rules.len(), RULES.len());
}

#[test]
fn accept_without_real_evidence_degrades_to_unknown() {
    let mut fake = accept_all();
    for v in &mut fake.verdicts {
        v.evidence = vec!["原文里没有这句话".into()];
    }
    let checked = validate(&fake, BODY).unwrap();
    assert_eq!(checked.suggestion, IntakeSuggestion::Unknown);
    assert!(checked.evidence.is_empty());

    let mut one_failed = accept_all();
    one_failed.verdicts[0].pass = false;
    assert_eq!(
        validate(&one_failed, BODY).unwrap().suggestion,
        IntakeSuggestion::Unknown
    );
}

#[test]
fn evidence_match_ignores_whitespace_differences() {
    let mut raw = accept_all();
    raw.verdicts[0].evidence = vec!["请帮忙修一下登录页的报错 ".into()];
    raw.verdicts[1] = RawVerdict {
        rule: raw.verdicts[1].rule.clone(),
        pass: true,
        evidence: vec!["@me-login  请帮忙".into()],
    };
    assert_eq!(
        validate(&raw, BODY).unwrap().suggestion,
        IntakeSuggestion::Accept
    );
}

#[test]
fn observe_records_would_accept_without_accepting() {
    let (_dir, mut conn) = db();
    save(&conn, &settings_with(IntakeMode::Observe));
    let id = queued_id(submit(&mut conn, false, trigger(IntakeStrength::Inferred)));
    assert_eq!(
        judge_one(&mut conn, &id, Ok(accept_all())),
        JudgeEffect::Recorded
    );
    let item = store::get(&conn, &id).unwrap().item;
    assert_eq!(item.state, IntakeState::Pending);
    assert_eq!(item.judge_state, JudgeState::Done);
    assert!(item.would_accept);
    assert_eq!(item.suggested_title.as_deref(), Some("修登录页报错"));
    assert_eq!(
        store::count_events(&conn, &id, event_kind::WOULD_ACCEPT).unwrap(),
        1
    );
    assert!(!item.evidence.is_empty());
}

#[test]
fn auto_accepts_inferred_with_capped_mandate() {
    let (_dir, mut conn) = db();
    save(&conn, &settings_with(IntakeMode::Auto));
    let id = queued_id(submit(&mut conn, false, trigger(IntakeStrength::Inferred)));
    let JudgeEffect::AutoAccepted(issue_id) = judge_one(&mut conn, &id, Ok(accept_all())) else {
        panic!("auto 应接入");
    };
    let item = store::get(&conn, &id).unwrap().item;
    assert_eq!(item.state, IntakeState::Accepted);
    assert_eq!(item.decided_by.as_deref(), Some("auto"));
    let m = mandate::latest(&conn, &issue_id).unwrap().unwrap();
    assert_eq!(m.actor, Actor::SourcePerson(format!("github/{ALICE}")));
    assert!(!m.explicit);
    assert_eq!(m.max_tier, Tier::Commit);
    assert_eq!(
        store::count_events(&conn, &id, event_kind::AUTO_ACCEPTED).unwrap(),
        1
    );
}

#[test]
fn auto_never_accepts_explicit_assignments() {
    let (_dir, mut conn) = db();
    save(&conn, &settings_with(IntakeMode::Auto));
    let id = queued_id(submit(&mut conn, false, trigger(IntakeStrength::Explicit)));
    assert_eq!(
        judge_one(&mut conn, &id, Ok(accept_all())),
        JudgeEffect::Recorded
    );
    assert_eq!(
        store::get(&conn, &id).unwrap().item.state,
        IntakeState::Pending
    );
}

#[test]
fn auto_does_not_accept_unknown_suggestion() {
    let (_dir, mut conn) = db();
    save(&conn, &settings_with(IntakeMode::Auto));
    let id = queued_id(submit(&mut conn, false, trigger(IntakeStrength::Inferred)));
    let mut raw = accept_all();
    raw.verdicts[0].evidence.clear();
    assert_eq!(judge_one(&mut conn, &id, Ok(raw)), JudgeEffect::Recorded);
    assert_eq!(
        store::get(&conn, &id).unwrap().item.state,
        IntakeState::Pending
    );
}

#[test]
fn judge_failure_marks_failed_and_releases_lock() {
    let (_dir, mut conn) = db();
    save(&conn, &settings_with(IntakeMode::Auto));
    let id = queued_id(submit(&mut conn, false, trigger(IntakeStrength::Inferred)));
    assert_eq!(
        judge_one(&mut conn, &id, Err(JudgeError::local("timeout"))),
        JudgeEffect::Failed
    );
    let item = store::get(&conn, &id).unwrap().item;
    assert_eq!(item.judge_state, JudgeState::Failed);
    assert_eq!(item.state, IntakeState::Pending);
    let locks: i64 = conn
        .query_row("SELECT COUNT(*) FROM issue_intake_judging", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(locks, 0);
}

#[test]
fn one_judgement_per_thread_at_a_time() {
    let (_dir, mut conn) = db();
    save(&conn, &settings_with(IntakeMode::Observe));
    let first = queued_id(submit(&mut conn, false, trigger(IntakeStrength::Inferred)));
    let mut second = trigger(IntakeStrength::Inferred);
    second.comment_id = "2".into();
    second.link = "https://github.com/acme/app/issues/7#issuecomment-2".into();
    let second = queued_id(submit(&mut conn, false, second));
    let claimed = judge::claim(&mut conn, NOW, 8).unwrap();
    assert_eq!(claimed, vec![first.clone()]);
    assert!(judge::claim(&mut conn, NOW + 1, 8).unwrap().is_empty());
    apply_judgement(&mut conn, &first, Ok(accept_all()), &Policy::current(), NOW).unwrap();
    assert_eq!(judge::claim(&mut conn, NOW + 2, 8).unwrap(), vec![second]);
}

#[test]
fn expired_judge_lease_can_be_taken_over() {
    let (_dir, mut conn) = db();
    save(&conn, &settings_with(IntakeMode::Observe));
    let id = queued_id(submit(&mut conn, false, trigger(IntakeStrength::Inferred)));
    assert_eq!(judge::claim(&mut conn, NOW, 8).unwrap(), vec![id.clone()]);
    assert_eq!(
        judge::claim(&mut conn, NOW + JUDGE_LEASE_MS, 8).unwrap(),
        vec![id]
    );
}

#[test]
fn judgement_after_user_decision_is_skipped() {
    let (_dir, mut conn) = db();
    save(&conn, &settings_with(IntakeMode::Auto));
    let id = queued_id(submit(&mut conn, false, trigger(IntakeStrength::Inferred)));
    judge::claim(&mut conn, NOW, 8).unwrap();
    decide::reject(&mut conn, &id, "", NOW).unwrap();
    let effect = apply_judgement(&mut conn, &id, Ok(accept_all()), &Policy::current(), NOW);
    assert_eq!(effect.unwrap(), JudgeEffect::Skipped);
}

#[test]
fn user_accept_signs_explicit_mandate_and_audit() {
    let (_dir, mut conn) = db();
    save(&conn, &settings_with(IntakeMode::Observe));
    let id = queued_id(submit(&mut conn, false, trigger(IntakeStrength::Explicit)));
    let input = IntakeAcceptInput {
        title: Some("自定义标题".into()),
        max_tier: Some(Tier::LocalEdit),
        ..IntakeAcceptInput::default()
    };
    let policy = Policy::current();
    let issue_id = decide::accept(&mut conn, &id, &input, Decider::SelfUser, &policy, NOW).unwrap();
    let m = mandate::latest(&conn, &issue_id).unwrap().unwrap();
    assert!(m.explicit);
    assert_eq!(m.max_tier, Tier::LocalEdit);
    let audits = crate::issues::audit::count(&conn, &id, "intake_decision").unwrap();
    assert_eq!(audits, 1);
    let again = decide::accept(&mut conn, &id, &input, Decider::SelfUser, &policy, NOW);
    assert_eq!(
        again.unwrap_err().code,
        crate::issues::codes::ISSUE_INTAKE_DECIDED
    );
}

#[test]
fn user_cannot_exceed_source_cap() {
    let (_dir, mut conn) = db();
    let mut s = settings_with(IntakeMode::Observe);
    s.feishu.enabled = true;
    s.allowlist.push(format!("feishu:{ALICE}"));
    save(&conn, &s);
    let mut t = trigger(IntakeStrength::Inferred);
    t.source = IntakeSource::Feishu;
    let id = queued_id(submit(&mut conn, true, t));
    let input = IntakeAcceptInput {
        title: None,
        max_tier: Some(Tier::Commit),
        ..IntakeAcceptInput::default()
    };
    let result = decide::accept(
        &mut conn,
        &id,
        &input,
        Decider::SelfUser,
        &Policy::current(),
        NOW,
    );
    assert_eq!(
        result.unwrap_err().code,
        crate::issues::codes::ISSUE_TIER_NOT_GRANTABLE
    );
    assert_eq!(
        store::get(&conn, &id).unwrap().item.state,
        IntakeState::Pending
    );
}
