//! Q301：接单回执（`intake_receipt`）发送失败后，在待接入详情里经 `issue_intake_reply_retry`
//! （`reply_queue::retry`）手动重试：只对 failed 生效、重试后转 pending 并从头计次、只多一条
//! manual_retry 回执；已经是 pending / claimed 的不重排、不产生重复回执。

use super::fixtures::{db, NOW};
use super::writeback_fixtures::{accepted_github, count_kind};
use crate::issues::codes::ISSUE_STATE;
use crate::issues::forge_credential_constants::CRED_NONE;
use crate::issues::intake::dedupe_key::EffectKind;
use crate::issues::intake::reply_queue::{self, receipt, Settlement};
use crate::issues::intake::store as intake_store;
use crate::issues::intake::types::SideEffectState;
use crate::issues::intake::writeback;
use crate::issues::intake::writeback_queue;
use rusqlite::Connection;

/// 接入一条 GitHub 待接入并排好接单回执，返回 `(待接入 id, 回执副作用 id)`。
fn queued_receipt(conn: &mut Connection) -> (String, String) {
    let (intake_id, issue_id) = accepted_github(conn);
    let effect = writeback::enqueue_intake_receipt(conn, &issue_id, NOW)
        .unwrap()
        .expect("GitHub 来源应排一条接单回执");
    (intake_id, effect)
}

/// 认领并以「没有可用的 GitHub 凭据」结算：直接标为 failed。
fn fail_fatally(conn: &mut Connection, at: i64) {
    let claimed = reply_queue::claim_due(conn, at, 16).unwrap();
    assert_eq!(claimed.len(), 1);
    let fatal = Settlement::Fatal(CRED_NONE.into());
    reply_queue::settle(conn, &claimed[0].claim_id, fatal, at).unwrap();
}

fn manual_retries(conn: &Connection, effect: &str) -> usize {
    reply_queue::receipts(conn, effect)
        .unwrap()
        .iter()
        .filter(|r| r.outcome == receipt::MANUAL_RETRY)
        .count()
}

#[test]
fn failed_receipt_shows_on_the_intake_item_and_can_be_retried_once() {
    let (_dir, mut conn) = db();
    let (intake_id, effect) = queued_receipt(&mut conn);
    let item = intake_store::get(&conn, &intake_id).unwrap().item;
    assert_eq!(item.reply_state, Some(SideEffectState::Pending));
    assert_eq!(item.reply_effect_id.as_deref(), Some(effect.as_str()));

    fail_fatally(&mut conn, NOW + 1);
    let failed = intake_store::get(&conn, &intake_id).unwrap().item;
    assert_eq!(failed.reply_state, Some(SideEffectState::Failed));
    assert_eq!(failed.reply_attempts, 1);

    let retried = reply_queue::retry(&mut conn, &effect, NOW + 2).unwrap();
    assert_eq!(retried, intake_id);
    let row = writeback_queue::get(&conn, &effect).unwrap();
    assert_eq!((row.state, row.attempts), (SideEffectState::Pending, 0));
    assert_eq!(manual_retries(&conn, &effect), 1);
    // 重试只改这一条，不新排回执。
    assert_eq!(count_kind(&conn, EffectKind::IntakeReceipt), 1);
    // 重试后立即可发。
    let claimed = reply_queue::claim_due(&mut conn, NOW + 2, 16).unwrap();
    assert_eq!(claimed.len(), 1);
    assert_eq!(claimed[0].id, effect);
}

#[test]
fn pending_or_claimed_receipt_is_not_requeued() {
    let (_dir, mut conn) = db();
    let (_, effect) = queued_receipt(&mut conn);
    let receipts_before = reply_queue::receipts(&conn, &effect).unwrap().len();
    // pending：拒绝，回执数不变。
    let err = reply_queue::retry(&mut conn, &effect, NOW + 1).unwrap_err();
    assert_eq!(err.code, ISSUE_STATE);
    // claimed（正在发送）：同样拒绝。
    let claimed = reply_queue::claim_due(&mut conn, NOW + 1, 16).unwrap();
    assert_eq!(claimed.len(), 1);
    let err = reply_queue::retry(&mut conn, &effect, NOW + 2).unwrap_err();
    assert_eq!(err.code, ISSUE_STATE);
    let row = writeback_queue::get(&conn, &effect).unwrap();
    assert_eq!(row.state, SideEffectState::Claimed);
    assert_eq!(
        reply_queue::receipts(&conn, &effect).unwrap().len(),
        receipts_before
    );
    assert_eq!(manual_retries(&conn, &effect), 0);
}

#[test]
fn double_retry_after_failure_only_requeues_once() {
    let (_dir, mut conn) = db();
    let (_, effect) = queued_receipt(&mut conn);
    fail_fatally(&mut conn, NOW + 1);
    reply_queue::retry(&mut conn, &effect, NOW + 2).unwrap();
    // 连点第二下：已经是 pending，被拒，不多记回执。
    let err = reply_queue::retry(&mut conn, &effect, NOW + 2).unwrap_err();
    assert_eq!(err.code, ISSUE_STATE);
    assert_eq!(manual_retries(&conn, &effect), 1);
}
