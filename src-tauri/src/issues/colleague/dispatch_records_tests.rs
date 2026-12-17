//! 派出记录推导（待办历史 F3）：拒绝、本人收回、系统收回、改派、失效、派发失败，以及 Agent 进展不干扰。

use super::*;
use crate::issues::colleague::constants::ROLE_ASSIGNER;
use crate::issues::colleague::model::IssueColleagueInfo;
use crate::issues::colleague::store::{self as task_store, TaskRow};
use crate::issues::model::{Activity, AssigneeKind, IssueSource, Phase, ReviewerKind};
use crate::issues::rows::add_history_once;
use crate::issues::store::migrate;
use rusqlite::Connection;

const ISSUE: &str = "issue-1";
const OTHER_ISSUE: &str = "issue-2";
const U1: &str = "u-1";
const U2: &str = "u-2";
const ME: &str = "u-me";
const SELF_ACTOR: &str = "self";
const AGENT_ACTOR: &str = "agent:t-1";

fn ev(id: &str, at: i64, actor: &str, kind: &str, text: &str) -> HistoryEvent {
    HistoryEvent {
        id: id.to_owned(),
        at,
        actor: actor.to_owned(),
        kind: kind.to_owned(),
        text: text.to_owned(),
    }
}

fn colleague(uuid: &str) -> String {
    format!("{HISTORY_ACTOR_COLLEAGUE_PREFIX}{uuid}")
}

fn dispatched(id: &str, at: i64, uuid: &str) -> HistoryEvent {
    ev(id, at, SELF_ACTOR, hk::DISPATCHED, &colleague(uuid))
}

fn remote(id: &str, at: i64, actor: &str, text: &str) -> HistoryEvent {
    ev(id, at, actor, hk::STATUS, text)
}

#[test]
fn declined_then_redispatched_and_approved() {
    let events = [
        dispatched("h1", 1, U1),
        remote("h2", 2, &colleague(U1), "declined：本周排满了"),
        dispatched("h3", 3, U2),
        remote("h4", 4, &colleague(U2), "accepted"),
        ev("h5", 5, &colleague(U2), hk::SUBMITTED, "做完了"),
        remote("h6", 6, &colleague(ME), "approved"),
    ];
    let out = derive(ISSUE, &events, None);
    assert_eq!(out.len(), 2);
    assert_eq!(out[0].assignee_user_uuid, U1);
    assert_eq!(out[0].outcome, DispatchOutcome::Declined);
    assert_eq!(out[0].reason.as_deref(), Some("本周排满了"));
    assert_eq!(out[0].ended_at, Some(2));
    assert_eq!(out[0].anchor_history_id, "h2");
    assert_eq!(out[1].outcome, DispatchOutcome::Approved);
    assert_eq!(out[1].anchor_history_id, "h6");
}

#[test]
fn system_cancel_keeps_reason_code() {
    let events = [
        dispatched("h1", 1, U1),
        remote(
            "h2",
            2,
            HISTORY_ACTOR_COLLEAGUE_SYSTEM,
            "cancelled：member_left：对方已离开",
        ),
    ];
    let out = derive(ISSUE, &events, None);
    assert_eq!(out[0].outcome, DispatchOutcome::SystemCancelled);
    assert_eq!(out[0].reason_code.as_deref(), Some("member_left"));
    assert_eq!(out[0].reason.as_deref(), Some("对方已离开"));
}

#[test]
fn system_actor_without_code_is_recall_and_new_code_is_system() {
    let no_code = [
        dispatched("h1", 1, U1),
        remote("h2", 2, HISTORY_ACTOR_COLLEAGUE_SYSTEM, "cancelled"),
    ];
    assert_eq!(
        derive(ISSUE, &no_code, None)[0].outcome,
        DispatchOutcome::Recalled
    );
    let new_code = [
        dispatched("h1", 1, U1),
        remote(
            "h2",
            2,
            HISTORY_ACTOR_COLLEAGUE_SYSTEM,
            "cancelled：team_dissolved",
        ),
    ];
    let out = derive(ISSUE, &new_code, None);
    assert_eq!(out[0].outcome, DispatchOutcome::SystemCancelled);
    assert_eq!(out[0].reason_code.as_deref(), Some("team_dissolved"));
    assert_eq!(out[0].reason, None);
}

#[test]
fn recall_by_cancel_or_reassign() {
    let cancelled = [
        dispatched("h1", 1, U1),
        remote("h2", 2, &colleague(ME), "cancelled"),
    ];
    assert_eq!(
        derive(ISSUE, &cancelled, None)[0].outcome,
        DispatchOutcome::Recalled
    );
    let reassigned = [
        dispatched("h1", 1, U1),
        ev("h2", 2, SELF_ACTOR, HISTORY_KIND_REASSIGNED, SELF_ACTOR),
    ];
    let out = derive(ISSUE, &reassigned, None);
    assert_eq!(out[0].outcome, DispatchOutcome::Recalled);
    assert_eq!(out[0].anchor_history_id, "h2");
}

#[test]
fn redispatch_while_in_flight_is_superseded() {
    let events = [dispatched("h1", 1, U1), dispatched("h2", 2, U2)];
    let out = derive(ISSUE, &events, None);
    assert_eq!(out[0].outcome, DispatchOutcome::Superseded);
    assert_eq!(out[1].outcome, DispatchOutcome::InFlight);
    assert_eq!(out[1].ended_at, None);
}

#[test]
fn agent_progress_does_not_close_dispatch() {
    let events = [
        dispatched("h1", 1, U1),
        remote("h2", 2, AGENT_ACTOR, "declined：Agent 的进展正文"),
        ev("h3", 3, AGENT_ACTOR, hk::SUBMITTED, "Agent 交付"),
    ];
    let out = derive(ISSUE, &events, None);
    assert_eq!(out[0].outcome, DispatchOutcome::InFlight);
}

#[test]
fn mapping_fills_gone_only_for_same_assignee() {
    let events = [dispatched("h1", 1, U1)];
    let gone = MappingHint {
        assignee_user_uuid: U1.to_owned(),
        status: status::GONE.to_owned(),
        status_at: 9,
        reason: None,
        reason_code: None,
    };
    let out = derive(ISSUE, &events, Some(&gone));
    assert_eq!(out[0].outcome, DispatchOutcome::Gone);
    assert_eq!(out[0].ended_at, Some(9));
    assert_eq!(out[0].anchor_history_id, "h1");
    let other = MappingHint {
        assignee_user_uuid: U2.to_owned(),
        ..gone
    };
    assert_eq!(
        derive(ISSUE, &events, Some(&other))[0].outcome,
        DispatchOutcome::InFlight
    );
}

#[test]
fn dispatch_failed_is_its_own_record() {
    let events = [ev(
        "h1",
        1,
        SELF_ACTOR,
        HISTORY_KIND_DISPATCH_FAILED,
        "5601",
    )];
    let out = derive(ISSUE, &events, None);
    assert_eq!(out[0].outcome, DispatchOutcome::Failed);
    assert_eq!(out[0].assignee_user_uuid, "");
    assert_eq!(out[0].reason_code.as_deref(), Some("5601"));
}

fn conn() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    migrate(&mut conn).unwrap();
    conn
}

fn insert_issue(conn: &Connection, id: &str) {
    conn.execute(
        "INSERT INTO issue (id, title, description, acceptance, priority, source, assignee_kind,
             reviewer_kind, merge_on_accept, phase, activity, activity_at, created_at, updated_at)
         VALUES (?1, ?1, '', '', 1, ?2, ?3, ?4, 0, ?5, ?6, 0, 0, 0)",
        rusqlite::params![
            id,
            IssueSource::Manual.as_str(),
            AssigneeKind::SelfUser.as_str(),
            ReviewerKind::Human.as_str(),
            Phase::Open.as_str(),
            Activity::Idle.as_str(),
        ],
    )
    .unwrap();
}

fn history(conn: &Connection, id: &str, issue: &str, at: i64, actor: &str, kind: &str, text: &str) {
    add_history_once(conn, id, issue, actor, kind, text, at).unwrap();
}

#[test]
fn list_names_orders_and_filters() {
    let conn = conn();
    insert_issue(&conn, ISSUE);
    insert_issue(&conn, OTHER_ISSUE);
    history(
        &conn,
        "a1",
        ISSUE,
        10,
        SELF_ACTOR,
        hk::DISPATCHED,
        &colleague(U1),
    );
    history(
        &conn,
        "a2",
        ISSUE,
        11,
        &colleague(U1),
        hk::STATUS,
        "declined：忙",
    );
    history(
        &conn,
        "b1",
        OTHER_ISSUE,
        20,
        SELF_ACTOR,
        hk::DISPATCHED,
        &colleague(U2),
    );
    history(
        &conn,
        "b0",
        OTHER_ISSUE,
        5,
        AGENT_ACTOR,
        hk::STATUS,
        "Agent 进展",
    );
    let row = TaskRow {
        issue_id: OTHER_ISSUE.to_owned(),
        info: IssueColleagueInfo {
            share_uuid: "s-2".to_owned(),
            request_id: "r-2".to_owned(),
            role: ROLE_ASSIGNER.to_owned(),
            assignee_user_uuid: U2.to_owned(),
            assignee_display: "王五".to_owned(),
            status: status::PENDING.to_owned(),
            status_at: 20,
            reason: None,
            reason_code: None,
            suggest_user_uuid: None,
            submitted_summary: None,
            started_at: None,
        },
    };
    task_store::upsert(&conn, &row, 20).unwrap();

    let all = list(&conn, None).unwrap();
    assert_eq!(all.len(), 2);
    assert_eq!(all[0].issue_id, OTHER_ISSUE);
    assert_eq!(all[0].assignee_display.as_deref(), Some("王五"));
    assert_eq!(all[0].outcome, DispatchOutcome::InFlight);
    assert_eq!(all[1].outcome, DispatchOutcome::Declined);
    assert_eq!(all[1].assignee_display, None);

    let one = list(&conn, Some(ISSUE)).unwrap();
    assert_eq!(one.len(), 1);
    assert_eq!(one[0].anchor_history_id, "a2");
}
