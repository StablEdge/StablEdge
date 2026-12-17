//! Q305：auto 接入与本人接入共用同一个接单回执入口（`writeback::enqueue_intake_receipt_or_warn`），
//! 每个任务只排一条。

use super::fixtures::{db, NOW};
use super::intake_fixtures::*;
use super::writeback_fixtures::count_kind;
use crate::issues::intake::dedupe_key::EffectKind;
use crate::issues::intake::flow::{apply_judgement, JudgeEffect};
use crate::issues::intake::judge;
use crate::issues::intake::types::{IntakeMode, IntakeStrength, SideEffectState};
use crate::issues::intake::writeback;
use crate::issues::intake::writeback_queue;
use crate::issues::mandate::Policy;

#[test]
fn auto_accept_queues_one_pending_intake_receipt() {
    let (_dir, mut conn) = db();
    save(&conn, &settings_with(IntakeMode::Auto));
    let id = queued_id(submit(&mut conn, false, trigger(IntakeStrength::Inferred)));
    assert_eq!(judge::claim(&mut conn, NOW, 8).unwrap(), vec![id.clone()]);
    let effect = apply_judgement(&mut conn, &id, Ok(accept_all()), &Policy::current(), NOW);
    let JudgeEffect::AutoAccepted(issue_id) = effect.unwrap() else {
        panic!("auto 应接入");
    };
    let receipt = writeback_queue::latest_for_issue(&conn, &issue_id, EffectKind::IntakeReceipt)
        .unwrap()
        .expect("auto 接入后应有一条接单回执");
    assert_eq!(receipt.state, SideEffectState::Pending);
    assert_eq!(receipt.target, "acme/app#7");
    assert_eq!(count_kind(&conn, EffectKind::IntakeReceipt), 1);

    // 手动接入的命令层入口再触发一次（同一任务）：仍只有一条。
    writeback::enqueue_intake_receipt_or_warn(&conn, &issue_id, NOW + 1);
    assert_eq!(count_kind(&conn, EffectKind::IntakeReceipt), 1);
}
