//! 回写来源（Q175-D4）给界面的视图：右栏与弹窗的数据、列表行「回写没发出去」、手动重试。

use super::fixtures::{create, db, NOW};
use super::writeback_fixtures::*;
use crate::issues::codes::{ISSUE_STATE, ISSUE_WRITEBACK_UNSUPPORTED};
use crate::issues::intake::dedupe_key::EffectKind;
use crate::issues::intake::reply_queue::{self, Settlement};
use crate::issues::intake::types::{IntakeSource, SideEffectState};
use crate::issues::intake::writeback;
use crate::issues::intake::writeback_constants::WRITEBACK_BODY_MAX_CHARS;
use crate::issues::intake::writeback_view::{needs_attention, view};
use crate::issues::lifecycle;
use crate::issues::model::Outcome;

#[test]
fn view_shows_source_target_and_latest_writeback() {
    let (_dir, mut conn) = db();
    let (_, issue_id) = accepted_github(&mut conn);
    let before = view(&conn, &issue_id, NOW).unwrap();
    assert_eq!(before.source, Some(IntakeSource::Github));
    assert_eq!(before.target.as_deref(), Some(TARGET));
    assert!(before.supported);
    assert_eq!((before.effect_id, before.state), (None, None));
    assert_eq!(before.max_chars as usize, WRITEBACK_BODY_MAX_CHARS);

    lifecycle::close(&mut conn, &issue_id, Outcome::Completed, "", NOW).unwrap();
    let drafted = view(&conn, &issue_id, NOW).unwrap();
    assert_eq!(drafted.state, Some(SideEffectState::Draft));
    assert!(drafted.body.unwrap().contains("已完成"));
    assert_eq!(drafted.receipts.len(), 1);
    // 接入回执不算完成回写。
    writeback::enqueue_intake_receipt(&conn, &issue_id, NOW).unwrap();
    assert_eq!(count_kind(&conn, EffectKind::IntakeReceipt), 1);
    assert_eq!(
        view(&conn, &issue_id, NOW).unwrap().effect_id,
        drafted.effect_id
    );
}

#[test]
fn manual_issue_view_is_unsupported() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    let v = view(&conn, &issue.id, NOW).unwrap();
    assert_eq!((v.source, v.supported), (None, false));
}

#[test]
fn attention_lists_drafts_and_failures_but_not_sent_or_skipped() {
    let (_dir, mut conn) = db();
    let (_, a) = accepted_github(&mut conn);
    lifecycle::close(&mut conn, &a, Outcome::Completed, "", NOW).unwrap();
    let listed = needs_attention(&conn).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(
        (listed[0].issue_id.as_str(), listed[0].state),
        (a.as_str(), SideEffectState::Draft)
    );
    let effect = writeback_of(&conn, &a).unwrap().id;
    writeback::skip(&conn, &effect, NOW).unwrap();
    assert!(needs_attention(&conn).unwrap().is_empty());
}

#[test]
fn retry_only_applies_to_failed_writebacks() {
    let (_dir, mut conn) = db();
    let (_, issue_id) = accepted_github(&mut conn);
    lifecycle::close(&mut conn, &issue_id, Outcome::Completed, "", NOW).unwrap();
    let effect = writeback_of(&conn, &issue_id).unwrap().id;
    let err = writeback::retry(&mut conn, &effect, NOW).unwrap_err();
    assert_eq!(err.code, ISSUE_STATE);
    writeback::confirm(&conn, &effect, "好了", NOW).unwrap();
    let claimed = reply_queue::claim_due(&mut conn, NOW + 1, 16).unwrap();
    let fatal = Settlement::Fatal("x".into());
    reply_queue::settle(&mut conn, &claimed[0].claim_id, fatal, NOW + 1).unwrap();
    let listed = needs_attention(&conn).unwrap();
    assert_eq!(listed[0].state, SideEffectState::Failed);
    let row = writeback::retry(&mut conn, &effect, NOW + 2).unwrap();
    assert_eq!((row.state, row.attempts), (SideEffectState::Pending, 0));
    assert!(needs_attention(&conn).unwrap().is_empty());
}

#[test]
fn retry_refuses_non_writeback_effects() {
    let (_dir, mut conn) = db();
    let (_, issue_id) = accepted_github(&mut conn);
    let receipt = writeback::enqueue_intake_receipt(&conn, &issue_id, NOW)
        .unwrap()
        .unwrap();
    let err = writeback::retry(&mut conn, &receipt, NOW).unwrap_err();
    assert_eq!(err.code, ISSUE_WRITEBACK_UNSUPPORTED);
}
