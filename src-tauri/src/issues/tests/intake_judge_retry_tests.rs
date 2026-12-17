//! 研判失败的延后、上限与「重新研判」（消息互通 F5）。

use super::fixtures::{db, NOW};
use super::intake_fixtures::*;
use crate::issues::codes::ISSUE_INVALID_INPUT;
use crate::issues::intake::constants::{
    INTAKE_JUDGE_CREDENTIALS, INTAKE_JUDGE_NO_MODEL, JUDGE_LEASE_MS, JUDGE_MAX_DEFERRALS,
};
use crate::issues::intake::decide::{self, Decider};
use crate::issues::intake::flow::{apply_judgement, JudgeEffect};
use crate::issues::intake::judge;
use crate::issues::intake::judge_client::JudgeError;
use crate::issues::intake::store::{self, event_kind};
use crate::issues::intake::types::{
    IntakeAcceptInput, IntakeMode, IntakeState, IntakeStrength, JudgeState,
};
use crate::issues::mandate::Policy;
use rusqlite::Connection;

const NOISY_UPSTREAM: &str = "INTAKE_JUDGE_BAD_OUTPUT";

fn coded(code: &str, retryable: bool) -> JudgeError {
    JudgeError {
        code: Some(code.to_owned()),
        message: "x".repeat(1_000),
        retryable,
    }
}

/// 第 `round` 轮：租约过期后重新认领并写结论。
fn judge_round(
    conn: &mut Connection,
    id: &str,
    round: i64,
    raw: Result<judge::RawJudgement, JudgeError>,
) -> JudgeEffect {
    let at = NOW + round * JUDGE_LEASE_MS;
    let claimed = judge::claim(conn, at, 8).unwrap();
    assert!(claimed.contains(&id.to_owned()), "第 {round} 轮应能认领");
    apply_judgement(conn, id, raw, &Policy::current(), at).unwrap()
}

fn queued(conn: &mut Connection) -> String {
    save(conn, &settings_with(IntakeMode::Observe));
    queued_id(submit(conn, false, trigger(IntakeStrength::Inferred)))
}

#[test]
fn no_model_keeps_pending_and_records_deferred() {
    let (_dir, mut conn) = db();
    let id = queued(&mut conn);
    let effect = judge_round(&mut conn, &id, 0, Err(coded(INTAKE_JUDGE_NO_MODEL, false)));
    assert_eq!(effect, JudgeEffect::Deferred);
    let item = store::get(&conn, &id).unwrap().item;
    assert_eq!(item.judge_state, JudgeState::Pending);
    assert_eq!(item.state, IntakeState::Pending);
    assert_eq!(
        store::count_events(&conn, &id, event_kind::JUDGE_DEFERRED).unwrap(),
        1
    );
    // 事件里只有码与截断文本。
    let detail: String = conn
        .query_row(
            "SELECT detail FROM issue_intake_event WHERE intake_id = ?1 AND kind = ?2",
            rusqlite::params![id, event_kind::JUDGE_DEFERRED],
            |r| r.get(0),
        )
        .unwrap();
    assert!(detail.contains(INTAKE_JUDGE_NO_MODEL));
    assert!(detail.chars().count() < 400);
    // 凭据码同样延后。
    let effect = judge_round(
        &mut conn,
        &id,
        1,
        Err(coded(INTAKE_JUDGE_CREDENTIALS, true)),
    );
    assert_eq!(effect, JudgeEffect::Deferred);
}

#[test]
fn deferrals_beyond_limit_mark_failed() {
    let (_dir, mut conn) = db();
    let id = queued(&mut conn);
    for round in 0..JUDGE_MAX_DEFERRALS {
        let effect = judge_round(
            &mut conn,
            &id,
            round,
            Err(coded(INTAKE_JUDGE_NO_MODEL, false)),
        );
        assert_eq!(effect, JudgeEffect::Deferred);
    }
    let last = judge_round(
        &mut conn,
        &id,
        JUDGE_MAX_DEFERRALS,
        Err(coded(INTAKE_JUDGE_NO_MODEL, false)),
    );
    assert_eq!(last, JudgeEffect::Failed);
    assert_eq!(
        store::get(&conn, &id).unwrap().item.judge_state,
        JudgeState::Failed
    );
}

#[test]
fn non_retryable_error_fails_immediately() {
    let (_dir, mut conn) = db();
    let id = queued(&mut conn);
    let effect = judge_round(&mut conn, &id, 0, Err(coded(NOISY_UPSTREAM, false)));
    assert_eq!(effect, JudgeEffect::Failed);
    assert_eq!(
        store::get(&conn, &id).unwrap().item.judge_state,
        JudgeState::Failed
    );
    assert_eq!(
        store::count_events(&conn, &id, event_kind::JUDGE_DEFERRED).unwrap(),
        0
    );
}

#[test]
fn judge_retry_only_applies_to_failed_pending_items() {
    let (_dir, mut conn) = db();
    let id = queued(&mut conn);
    // 还在排队（未失败）：拒绝。
    assert_eq!(
        judge::retry(&mut conn, &id, NOW).unwrap_err().code,
        ISSUE_INVALID_INPUT
    );
    for round in 0..=JUDGE_MAX_DEFERRALS {
        judge_round(
            &mut conn,
            &id,
            round,
            Err(coded(INTAKE_JUDGE_NO_MODEL, false)),
        );
    }
    assert_eq!(
        store::get(&conn, &id).unwrap().item.judge_state,
        JudgeState::Failed
    );
    judge::retry(&mut conn, &id, NOW).unwrap();
    assert_eq!(
        store::get(&conn, &id).unwrap().item.judge_state,
        JudgeState::Pending
    );
    // 计数清零：重试后又能延后。
    assert_eq!(judge::deferrals_since_retry(&conn, &id).unwrap(), 0);
    let round = JUDGE_MAX_DEFERRALS + 1;
    let effect = judge_round(
        &mut conn,
        &id,
        round,
        Err(coded(INTAKE_JUDGE_NO_MODEL, false)),
    );
    assert_eq!(effect, JudgeEffect::Deferred);

    // 已接入：拒绝。
    let other = {
        let mut t = trigger(IntakeStrength::Explicit);
        t.comment_id = "9".into();
        t.link = "https://github.com/acme/app/issues/7#issuecomment-9".into();
        queued_id(submit(&mut conn, false, t))
    };
    let input = IntakeAcceptInput::default();
    decide::accept(
        &mut conn,
        &other,
        &input,
        Decider::SelfUser,
        &Policy::current(),
        NOW,
    )
    .unwrap();
    assert_eq!(
        judge::retry(&mut conn, &other, NOW).unwrap_err().code,
        ISSUE_INVALID_INPUT
    );
}

#[test]
fn judge_error_code_reads_back_from_events() {
    let (_dir, mut conn) = db();
    let id = queued(&mut conn);
    assert_eq!(store::get(&conn, &id).unwrap().item.judge_error_code, None);
    judge_round(
        &mut conn,
        &id,
        0,
        Err(coded(INTAKE_JUDGE_CREDENTIALS, true)),
    );
    assert_eq!(
        store::get(&conn, &id)
            .unwrap()
            .item
            .judge_error_code
            .as_deref(),
        Some(INTAKE_JUDGE_CREDENTIALS)
    );
    judge_round(&mut conn, &id, 1, Err(coded(NOISY_UPSTREAM, false)));
    let listed = store::list(&conn, true).unwrap();
    assert_eq!(listed[0].judge_error_code.as_deref(), Some(NOISY_UPSTREAM));
}
