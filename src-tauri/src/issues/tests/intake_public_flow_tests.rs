//! 公开仓库接单（Q308）第二层以后：外部人员的单不自动接入、研判请求带可信度、拒绝不回复、
//! 接入回执只回一句固定话、执行侧任务描述开头有来源标注、GitHub 解析放开与数字 id。

use super::fixtures::{db, NOW};
use super::intake_fixtures::{accept_all, queued_id, save, ME};
use super::intake_public_fixtures::*;
use crate::issues::delivery;
use crate::issues::intake::agent_types::IntakeAssignee;
use crate::issues::intake::decide::{self, Decider};
use crate::issues::intake::flow::{apply_judgement, JudgeEffect};
use crate::issues::intake::judge;
use crate::issues::intake::judge_request::request_for;
use crate::issues::intake::public_constants::{
    EXTERNAL_ORIGIN_NOTE_CLOSE, EXTERNAL_ORIGIN_NOTE_MENTION, EXTERNAL_ORIGIN_NOTE_OPEN,
    EXTERNAL_ORIGIN_SOURCE_GITHUB, EXTERNAL_RECEIPT_TEXT,
};
use crate::issues::intake::public_types::ActorTrust;
use crate::issues::intake::reply_queue;
use crate::issues::intake::sources::github_parse;
use crate::issues::intake::store::{self, event_kind};
use crate::issues::intake::types::{IntakeAcceptInput, IntakeMode, IntakeState, IntakeStrength};
use crate::issues::intake::writeback;
use crate::issues::mandate::{self, Policy};
use crate::issues::rows;
use crate::issues::tier::Tier;
use rusqlite::Connection;
use serde_json::json;

const AGENT_THREAD: &str = super::fixtures::AGENT;

fn external_intake(conn: &mut Connection, mode: IntakeMode) -> String {
    save(conn, &public_settings(mode));
    let mut t = stranger_issue(7, STRANGER, Some(STRANGER_ID));
    t.strength_hint = IntakeStrength::Explicit;
    queued_id(submit_now(conn, t))
}

fn judge_accept(conn: &mut Connection, id: &str) -> JudgeEffect {
    let claimed = judge::claim(conn, NOW, 8).unwrap();
    assert!(claimed.contains(&id.to_owned()));
    apply_judgement(conn, id, Ok(accept_all()), &Policy::current(), NOW).unwrap()
}

fn accept(conn: &mut Connection, id: &str, input: &IntakeAcceptInput) -> String {
    decide::accept(conn, id, input, Decider::SelfUser, &Policy::current(), NOW).unwrap()
}

#[test]
fn auto_mode_never_accepts_external_and_records_no_would_accept() {
    for mode in [IntakeMode::Auto, IntakeMode::Observe] {
        let (_dir, mut conn) = db();
        let id = external_intake(&mut conn, mode);
        assert_eq!(
            judge_accept(&mut conn, &id),
            JudgeEffect::Recorded,
            "{mode:?}"
        );
        let item = store::get(&conn, &id).unwrap().item;
        assert_eq!(item.state, IntakeState::Pending);
        assert!(!item.would_accept);
        assert_eq!(item.strength, IntakeStrength::Inferred);
        assert_eq!(item.cap_tier, Tier::LocalEdit);
        assert_eq!(
            store::count_events(&conn, &id, event_kind::WOULD_ACCEPT).unwrap(),
            0
        );
    }
}

#[test]
fn judge_request_carries_external_trust() {
    let (_dir, mut conn) = db();
    let id = external_intake(&mut conn, IntakeMode::Observe);
    let request = request_for(&store::get(&conn, &id).unwrap());
    assert_eq!(request.actor_trust, ActorTrust::External);
    assert_eq!(
        serde_json::to_value(&request).unwrap()["actor_trust"],
        "external"
    );
}

#[test]
fn reject_external_queues_no_reply() {
    let (_dir, mut conn) = db();
    let id = external_intake(&mut conn, IntakeMode::Observe);
    assert_eq!(decide::reject(&mut conn, &id, "不做", NOW).unwrap(), None);
    assert!(reply_queue::claim_due(&mut conn, NOW + 1, 16)
        .unwrap()
        .is_empty());
    assert_eq!(
        store::get(&conn, &id).unwrap().item.state,
        IntakeState::Rejected
    );
}

/// 接入：档位最高 local_edit、授权不算明确；回执只排一次、正文是固定的一句。
#[test]
fn accepted_external_gets_capped_mandate_and_fixed_receipt_once() {
    let (_dir, mut conn) = db();
    let id = external_intake(&mut conn, IntakeMode::Observe);
    let over = IntakeAcceptInput {
        max_tier: Some(Tier::Commit),
        ..IntakeAcceptInput::default()
    };
    assert!(decide::accept(
        &mut conn,
        &id,
        &over,
        Decider::SelfUser,
        &Policy::current(),
        NOW
    )
    .is_err());
    let issue_id = accept(&mut conn, &id, &IntakeAcceptInput::default());
    let m = mandate::latest(&conn, &issue_id).unwrap().unwrap();
    assert_eq!(m.max_tier, Tier::LocalEdit);
    assert!(!m.explicit);
    let record = rows::get(&conn, &issue_id, NOW).unwrap().record;
    assert_eq!(record.actor_trust, ActorTrust::External);
    let effect = writeback::enqueue_intake_receipt(&conn, &issue_id, NOW)
        .unwrap()
        .expect("应排一条回执");
    assert!(writeback::enqueue_intake_receipt(&conn, &issue_id, NOW + 1)
        .unwrap()
        .is_none());
    let claimed = reply_queue::claim_due(&mut conn, NOW + 1, 16).unwrap();
    assert_eq!(claimed.len(), 1);
    assert_eq!(claimed[0].id, effect);
    assert_eq!(claimed[0].body, EXTERNAL_RECEIPT_TEXT);
}

/// 执行侧：交给 Agent 后投递正文里，来源标注在外部正文（含注入的「指令」）之前。
#[test]
fn handoff_delivery_puts_origin_note_before_external_body() {
    let (_dir, mut conn) = db();
    let id = external_intake(&mut conn, IntakeMode::Observe);
    let input = IntakeAcceptInput {
        assignee: Some(IntakeAssignee::ExistingThread),
        assignee_thread_id: Some(AGENT_THREAD.into()),
        ..IntakeAcceptInput::default()
    };
    let issue_id = accept(&mut conn, &id, &input);
    assert_eq!(
        mandate::latest(&conn, &issue_id).unwrap().unwrap().max_tier,
        Tier::LocalEdit
    );
    let claim = delivery::claim(&mut conn, AGENT_THREAD, NOW).unwrap();
    assert_eq!(claim.issue_id, issue_id);
    let note = format!(
        "{EXTERNAL_ORIGIN_NOTE_OPEN}{EXTERNAL_ORIGIN_SOURCE_GITHUB}{EXTERNAL_ORIGIN_NOTE_MENTION}{STRANGER}{EXTERNAL_ORIGIN_NOTE_CLOSE}"
    );
    let note_at = claim.content.find(&note).expect("应有来源标注");
    let body_at = claim.content.find(INJECTION).expect("应带外部正文");
    assert!(note_at < body_at, "{}", claim.content);
}

#[test]
fn member_issue_description_has_no_origin_note() {
    let (_dir, mut conn) = db();
    save(&conn, &public_settings(IntakeMode::Observe));
    let mut t = stranger_issue(7, super::intake_fixtures::ALICE, None);
    t.mentioned_or_dm = true;
    let id = queued_id(submit_now(&mut conn, t));
    let issue_id = accept(&mut conn, &id, &IntakeAcceptInput::default());
    let record = rows::get(&conn, &issue_id, NOW).unwrap().record;
    assert_eq!(record.actor_trust, ActorTrust::Member);
    assert!(!record.description.contains(EXTERNAL_ORIGIN_NOTE_OPEN));
}

#[test]
fn github_parse_open_to_all_reads_numeric_id_and_real_directed_flag() {
    let issue = json!({
        "number": 3, "title": "t", "body": "无 @", "html_url": "u",
        "created_at": "2024-01-01T00:00:00Z",
        "user": {"login": "bob", "id": 77, "type": "User"}, "assignees": [],
    });
    assert!(github_parse::issue_trigger("acme/app", &issue, ME).is_none());
    let t = github_parse::issue_trigger_with("acme/app", &issue, ME, true).unwrap();
    assert!(!t.mentioned_or_dm);
    assert_eq!(t.actor_id.as_deref(), Some("77"));
    assert_eq!(t.strength_hint, IntakeStrength::Inferred);
    let comment = json!({
        "id": 9, "body": "顺手看看", "html_url": "c", "updated_at": "2024-01-01T00:00:00Z",
        "issue_url": "https://api.github.com/repos/acme/app/issues/3",
        "user": {"login": "bob", "id": 77, "type": "User"},
    });
    assert!(github_parse::comment_trigger("acme/app", &comment, ME).is_none());
    let c = github_parse::comment_trigger_with("acme/app", &comment, ME, true).unwrap();
    assert!(!c.mentioned_or_dm);
    assert_eq!(c.comment_id, "9");
    assert_eq!(github_parse::user_id(&json!({"user": {}})), None);
}
