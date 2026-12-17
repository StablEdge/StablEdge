//! Q315 后续：改负责人给 Agent 时的「放开执行」（`allow_exec`）。与接入卡片同口径：
//! 只有外部来源且有本人接入记录的任务可以放开；是否外部由宿主推导；其余传真值拒绝且什么都不写。

use super::fixtures::{create, create_with, db, NOW};
use super::intake_fixtures::{queued_id, save, settings_with, submit, trigger};
use crate::issues::codes::ISSUE_INVALID_INPUT;
use crate::issues::colleague::reassign::{reassign, ReassignTarget};
use crate::issues::exec_cap::CAP_LOCAL_EDIT;
use crate::issues::exec_cap_derive::released;
use crate::issues::exec_cap_release::{state, NOT_EXTERNAL_MESSAGE, NO_INTAKE_MESSAGE};
use crate::issues::intake::decide::{self, Decider};
use crate::issues::intake::types::{IntakeAcceptInput, IntakeMode, IntakeStrength};
use crate::issues::mandate::Policy;
use crate::issues::model::{AssigneeKind, IssueSource};
use crate::issues::rows;
use rusqlite::Connection;

const THREAD: &str = "t-exec";

fn to_agent(allow_exec: bool) -> ReassignTarget {
    ReassignTarget::Agent {
        thread_id: THREAD.into(),
        reviewer_kind: None,
        reviewer_thread_id: None,
        max_tier: None,
        allow_exec,
    }
}

/// GitHub 待接入，本人接入、负责人留给自己：返回任务 id。
fn external_kept_by_self(conn: &mut Connection) -> String {
    save(conn, &settings_with(IntakeMode::Observe));
    let intake_id = queued_id(submit(conn, false, trigger(IntakeStrength::Explicit)));
    decide::accept(
        conn,
        &intake_id,
        &IntakeAcceptInput::default(),
        Decider::SelfUser,
        &Policy::current(),
        NOW,
    )
    .unwrap()
}

fn delivery_count(conn: &Connection, issue_id: &str) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM issue_delivery WHERE issue_id = ?1",
        [issue_id],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn external_handoff_with_allow_exec_is_released() {
    let (_dir, mut conn) = db();
    let id = external_kept_by_self(&mut conn);
    assert!(!released(&conn, &id).unwrap());
    let record = reassign(&conn, &id, &to_agent(true), &Policy::current(), NOW + 1).unwrap();
    assert_eq!(record.assignee_kind, AssigneeKind::Agent);
    assert!(released(&conn, &id).unwrap());
    assert_eq!(
        state(&conn, &id).unwrap().cap.as_deref(),
        Some(CAP_LOCAL_EDIT)
    );
    // 再交一次（已放开）不重复记、不报错。
    reassign(&conn, &id, &to_agent(true), &Policy::current(), NOW + 2).unwrap();
}

#[test]
fn external_handoff_defaults_to_not_released() {
    let (_dir, mut conn) = db();
    let id = external_kept_by_self(&mut conn);
    reassign(&conn, &id, &to_agent(false), &Policy::current(), NOW + 1).unwrap();
    assert!(!released(&conn, &id).unwrap());
}

#[test]
fn local_issue_with_allow_exec_is_rejected_before_any_write() {
    let (_dir, mut conn) = db();
    let local = create(&mut conn);
    let before = delivery_count(&conn, &local.id);
    let history_before = rows::history(&conn, &local.id).unwrap().len();
    let error = reassign(
        &conn,
        &local.id,
        &to_agent(true),
        &Policy::current(),
        NOW + 1,
    )
    .unwrap_err();
    assert_eq!(error.code, ISSUE_INVALID_INPUT);
    assert!(error.message.contains(NOT_EXTERNAL_MESSAGE));
    assert_eq!(delivery_count(&conn, &local.id), before);
    assert_eq!(
        rows::history(&conn, &local.id).unwrap().len(),
        history_before
    );
    // 不带放开照常可以交。
    assert!(reassign(
        &conn,
        &local.id,
        &to_agent(false),
        &Policy::current(),
        NOW + 1
    )
    .is_ok());
}

/// 来源写着外部、但没有本人接入记录（推导不出可放开的接入）：拒绝。
#[test]
fn external_source_without_intake_is_rejected() {
    let (_dir, mut conn) = db();
    let issue = create_with(&mut conn, |edit| edit.source = Some(IssueSource::Github));
    let error = reassign(
        &conn,
        &issue.id,
        &to_agent(true),
        &Policy::current(),
        NOW + 1,
    )
    .unwrap_err();
    assert_eq!(error.code, ISSUE_INVALID_INPUT);
    assert!(error.message.contains(NO_INTAKE_MESSAGE));
    assert!(!released(&conn, &issue.id).unwrap());
}

/// 入参：`allowExec` 缺省为 false；camelCase 解析。
#[test]
fn reassign_input_allow_exec_defaults_to_false() {
    use crate::issues::colleague::model::IssueReassignInput;
    let plain: IssueReassignInput = serde_json::from_str(r#"{"kind":"agent"}"#).unwrap();
    assert!(!plain.allow_exec);
    let set: IssueReassignInput =
        serde_json::from_str(r#"{"kind":"agent","allowExec":true}"#).unwrap();
    assert!(set.allow_exec);
}
