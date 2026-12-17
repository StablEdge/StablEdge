//! 回写来源（Q175-D4）的完成钩子与草稿：只有验收通过才建草稿、确认后才可发、不回写有记录、
//! 手动建的任务没有回写、待接入的回复状态不受回写影响、接入回执。

use super::fixtures::{create, db, NOW};
use super::intake_fixtures::trigger;
use super::writeback_fixtures::*;
use crate::issues::codes::{ISSUE_INVALID_INPUT, ISSUE_STATE, ISSUE_WRITEBACK_UNSUPPORTED};
use crate::issues::constants::history_kind as hk;
use crate::issues::intake::dedupe_key::EffectKind;
use crate::issues::intake::reply_queue;
use crate::issues::intake::store as intake_store;
use crate::issues::intake::types::{IntakeSource, IntakeStrength, SideEffectState};
use crate::issues::intake::writeback::{self, intake_receipt_body};
use crate::issues::intake::writeback_constants::{
    INTAKE_RECEIPT_TEXT, WRITEBACK_BODY_MAX_CHARS, WRITEBACK_DONE_CLOSE, WRITEBACK_DONE_OPEN,
};
use crate::issues::lifecycle;
use crate::issues::model::Outcome;
use crate::issues::rows;

#[test]
fn completed_and_merged_create_a_draft_that_is_never_claimed() {
    for outcome in [Outcome::Completed, Outcome::Merged] {
        let (_dir, mut conn) = db();
        let (_, issue_id) = accepted_github(&mut conn);
        lifecycle::close(&mut conn, &issue_id, outcome, "", NOW).unwrap();
        let draft = writeback_of(&conn, &issue_id).expect("应有草稿");
        assert_eq!(draft.state, SideEffectState::Draft);
        assert_eq!(draft.source, IntakeSource::Github);
        assert_eq!(draft.target, TARGET);
        let title = rows::get(&conn, &issue_id, NOW).unwrap().record.title;
        assert_eq!(
            draft.body,
            format!("{WRITEBACK_DONE_OPEN}{title}{WRITEBACK_DONE_CLOSE}")
        );
        // 草稿在本人确认前不会被认领发送。
        assert!(reply_queue::claim_due(&mut conn, NOW + 1_000_000, 16)
            .unwrap()
            .is_empty());
    }
}

#[test]
fn closed_dropped_cancelled_create_no_draft() {
    for outcome in [Outcome::Closed, Outcome::Dropped, Outcome::Cancelled] {
        let (_dir, mut conn) = db();
        let (_, issue_id) = accepted_github(&mut conn);
        lifecycle::close(&mut conn, &issue_id, outcome, "", NOW).unwrap();
        assert!(writeback_of(&conn, &issue_id).is_none(), "{outcome:?}");
    }
    let (_dir, mut conn) = db();
    let (_, issue_id) = accepted_github(&mut conn);
    lifecycle::stop(&mut conn, &issue_id, "不做了", NOW).unwrap();
    assert!(writeback_of(&conn, &issue_id).is_none());
}

#[test]
fn manual_issue_has_no_writeback_and_manual_open_is_refused() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    lifecycle::close(&mut conn, &issue.id, Outcome::Completed, "", NOW).unwrap();
    assert!(writeback_of(&conn, &issue.id).is_none());
    let err = writeback::open_manual(&conn, &issue.id, NOW).unwrap_err();
    assert_eq!(err.code, ISSUE_WRITEBACK_UNSUPPORTED);
}

#[test]
fn source_without_reply_target_gets_no_draft() {
    let (_dir, mut conn) = db();
    let mut t = trigger(IntakeStrength::Explicit);
    t.reply_to = None;
    let (_, issue_id) = accepted_from(&mut conn, t);
    lifecycle::close(&mut conn, &issue_id, Outcome::Completed, "", NOW).unwrap();
    assert!(writeback_of(&conn, &issue_id).is_none());
}

#[test]
fn confirm_moves_draft_to_pending_with_edited_body_then_claimable() {
    let (_dir, mut conn) = db();
    let (_, issue_id) = accepted_github(&mut conn);
    lifecycle::close(&mut conn, &issue_id, Outcome::Completed, "", NOW).unwrap();
    let draft = writeback_of(&conn, &issue_id).unwrap();
    let err = writeback::confirm(&conn, &draft.id, "   ", NOW).unwrap_err();
    assert_eq!(err.code, ISSUE_INVALID_INPUT);
    let long = "字".repeat(WRITEBACK_BODY_MAX_CHARS + 1);
    assert_eq!(
        writeback::confirm(&conn, &draft.id, &long, NOW)
            .unwrap_err()
            .code,
        ISSUE_INVALID_INPUT
    );
    let row = writeback::confirm(&conn, &draft.id, " 修好了，见 PR ", NOW + 1).unwrap();
    assert_eq!(row.state, SideEffectState::Pending);
    assert_eq!(row.body, "修好了，见 PR");
    // 已确认的不能再确认。
    let err = writeback::confirm(&conn, &draft.id, "再来", NOW + 2).unwrap_err();
    assert_eq!(err.code, ISSUE_STATE);
    let claimed = reply_queue::claim_due(&mut conn, NOW + 2, 16).unwrap();
    assert_eq!(claimed.len(), 1);
    assert_eq!(claimed[0].kind, EffectKind::CompletionWriteback);
    assert_eq!(claimed[0].issue_id.as_deref(), Some(issue_id.as_str()));
}

#[test]
fn skip_records_history_and_never_sends() {
    let (_dir, mut conn) = db();
    let (_, issue_id) = accepted_github(&mut conn);
    lifecycle::close(&mut conn, &issue_id, Outcome::Completed, "", NOW).unwrap();
    let draft = writeback_of(&conn, &issue_id).unwrap();
    let row = writeback::skip(&conn, &draft.id, NOW + 1).unwrap();
    assert_eq!(row.state, SideEffectState::Skipped);
    assert_eq!(history_count(&conn, &issue_id, hk::WRITEBACK_SKIPPED), 1);
    assert!(reply_queue::claim_due(&mut conn, NOW + 1_000_000, 16)
        .unwrap()
        .is_empty());
    let issue = rows::get(&conn, &issue_id, NOW + 2).unwrap().record;
    assert_eq!(issue.outcome, Some(Outcome::Completed), "任务状态不受影响");
}

#[test]
fn manual_open_after_close_reuses_open_draft() {
    let (_dir, mut conn) = db();
    let (_, issue_id) = accepted_github(&mut conn);
    lifecycle::close(&mut conn, &issue_id, Outcome::Closed, "", NOW).unwrap();
    let first = writeback::open_manual(&conn, &issue_id, NOW).unwrap();
    let again = writeback::open_manual(&conn, &issue_id, NOW + 1).unwrap();
    assert_eq!(first, again);
    assert_eq!(count_kind(&conn, EffectKind::CompletionWriteback), 1);
}

/// 必测②（入队层）：同一次完成事件重复触发（钩子重放），只有一条回写、一条 drafted 回执。
#[test]
fn replayed_completion_hook_keeps_one_draft_and_one_receipt() {
    let (_dir, mut conn) = db();
    let (_, issue_id) = accepted_github(&mut conn);
    lifecycle::close(&mut conn, &issue_id, Outcome::Completed, "", NOW).unwrap();
    let first = writeback_of(&conn, &issue_id).expect("应有草稿").id;
    writeback::on_end(&conn, &issue_id, Outcome::Completed, NOW + 1).unwrap();
    let again = writeback::draft_on_end(&conn, &issue_id, Outcome::Completed, NOW + 2).unwrap();
    assert_eq!(again.as_deref(), Some(first.as_str()));
    assert_eq!(count_kind(&conn, EffectKind::CompletionWriteback), 1);
    assert_eq!(reply_queue::receipts(&conn, &first).unwrap().len(), 1);
}

#[test]
fn writeback_does_not_change_intake_reply_state() {
    let (_dir, mut conn) = db();
    let (intake_id, issue_id) = accepted_github(&mut conn);
    lifecycle::close(&mut conn, &issue_id, Outcome::Completed, "", NOW).unwrap();
    let item = intake_store::get(&conn, &intake_id).unwrap().item;
    assert_eq!(item.reply_state, None);
    assert_eq!(item.reply_effect_id, None);
}

#[test]
fn intake_receipt_is_queued_once_for_github() {
    let (_dir, mut conn) = db();
    let (_, issue_id) = accepted_github(&mut conn);
    let id = writeback::enqueue_intake_receipt(&conn, &issue_id, NOW)
        .unwrap()
        .expect("GitHub 来源应排一条接入回执");
    assert!(writeback::enqueue_intake_receipt(&conn, &issue_id, NOW + 1)
        .unwrap()
        .is_none());
    let claimed = reply_queue::claim_due(&mut conn, NOW + 1, 16).unwrap();
    assert_eq!(claimed.len(), 1);
    assert_eq!(claimed[0].id, id);
    assert_eq!(claimed[0].kind, EffectKind::IntakeReceipt);
    assert_eq!(claimed[0].body, INTAKE_RECEIPT_TEXT);
}

#[test]
fn intake_receipt_body_mentions_due_date_only_when_present() {
    assert_eq!(intake_receipt_body(None), INTAKE_RECEIPT_TEXT);
    let with_due = intake_receipt_body(Some(NOW));
    assert!(with_due.starts_with(INTAKE_RECEIPT_TEXT) && with_due != INTAKE_RECEIPT_TEXT);
}
