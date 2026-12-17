//! 本人开始做 / 停下（Q322）：开始 / 停下 × 负责人（本人 / Agent）、幂等（重复点只记一次历史、
//! 不推进 `updated_at`）、未结束才行、同事负责与同事派来的拒绝、只读镜像行拒绝，以及负责人或
//! 执行者一变就清空 `self_started_at` 的每条路径。

use super::colleague_fixtures::state;
use super::fixtures::{create, create_with, db, NOW};
#[cfg(not(feature = "me"))]
use crate::issues::codes::ISSUE_SYNC_READ_ONLY;
use crate::issues::codes::{ISSUE_COLLEAGUE_TRANSITION, ISSUE_NOT_SELF_OWNED, ISSUE_STATE};
use crate::issues::colleague::assign::{record_assigned, Assignee};
use crate::issues::colleague::constants::{status, ROLE_ASSIGNEE};
use crate::issues::colleague::model::IssueColleagueInfo;
use crate::issues::colleague::reassign::{reassign, ReassignTarget};
use crate::issues::colleague::remote::apply;
use crate::issues::colleague::store::{upsert, TaskRow};
use crate::issues::constants::history_kind as hk;
use crate::issues::mandate::Policy;
use crate::issues::model::{AssigneeKind, IssueStatus, Outcome};
#[cfg(not(feature = "me"))]
use crate::issues::sync::stabledge_constants as sc;
use crate::issues::sync_shared::todo as del;
#[cfg(not(feature = "me"))]
use crate::issues::sync_shared::todo::{ensure_writable, WriteKind};
#[cfg(not(feature = "me"))]
use crate::issues::todo_meta;
use crate::issues::{lifecycle, rows, self_start};
use rusqlite::Connection;

const SHARE: &str = "s-1";
const STARTED_AT: i64 = NOW + 1;
#[cfg(not(feature = "me"))]
const OTHER_DEVICE: &str = "device-other";
const STRAY_THREAD: &str = "thread-stray";

fn self_issue(conn: &mut Connection) -> String {
    create_with(conn, |input| {
        input.assignee_kind = AssigneeKind::SelfUser;
        input.assignee_thread_id = None;
    })
    .id
}

/// 本人任务并已点开始（`STARTED_AT`）。
fn started(conn: &mut Connection) -> String {
    let id = self_issue(conn);
    let record = self_start::start(conn, &id, STARTED_AT).unwrap();
    assert_eq!(record.self_started_at, Some(STARTED_AT));
    assert_eq!(record.status, IssueStatus::Running);
    id
}

fn started_at(conn: &Connection, id: &str) -> Option<i64> {
    rows::get(conn, id, NOW).unwrap().record.self_started_at
}

/// 绕过命令直接写这一列（模拟清除路径之前已记下的开始时间）。
fn force_started(conn: &Connection, id: &str) {
    conn.execute(
        "UPDATE issue SET self_started_at = ?1 WHERE id = ?2",
        rusqlite::params![STARTED_AT, id],
    )
    .unwrap();
}

fn history_count(conn: &Connection, id: &str, kind: &str) -> usize {
    rows::history(conn, id)
        .unwrap()
        .iter()
        .filter(|h| h.kind == kind)
        .count()
}

fn colleague() -> Assignee {
    Assignee {
        user_uuid: "u-bob".into(),
        display: "Bob".into(),
    }
}

fn assign_to_colleague(conn: &Connection, id: &str, now: i64) {
    let task = state(status::PENDING, "2026-11-05T10:00:00Z");
    record_assigned(conn, id, SHARE, &colleague(), &task, now).unwrap();
}

#[test]
fn self_start_runs_and_self_stop_returns_idle() {
    let (_dir, mut conn) = db();
    let id = started(&mut conn);
    assert_eq!(history_count(&conn, &id, hk::SELF_STARTED), 1);
    let stopped = self_start::stop(&mut conn, &id, NOW + 2).unwrap();
    assert_eq!(stopped.self_started_at, None);
    assert_eq!(stopped.status, IssueStatus::Idle);
    assert_eq!(stopped.updated_at, NOW + 2);
    assert_eq!(history_count(&conn, &id, hk::SELF_STOPPED), 1);
}

#[test]
fn agent_owned_start_and_stop_are_rejected() {
    let (_dir, mut conn) = db();
    let id = create(&mut conn).id;
    let before = rows::get(&conn, &id, NOW).unwrap().record;
    let err = self_start::start(&mut conn, &id, NOW + 1).unwrap_err();
    assert_eq!(err.code, ISSUE_NOT_SELF_OWNED);
    let err = self_start::stop(&mut conn, &id, NOW + 1).unwrap_err();
    assert_eq!(err.code, ISSUE_NOT_SELF_OWNED);
    let after = rows::get(&conn, &id, NOW).unwrap().record;
    assert_eq!(after.self_started_at, None);
    assert_eq!(after.updated_at, before.updated_at);
}

#[test]
fn self_kind_with_thread_is_not_self_owned() {
    let (_dir, mut conn) = db();
    let id = create_with(&mut conn, |input| {
        input.assignee_kind = AssigneeKind::SelfUser;
        input.assignee_thread_id = None;
    })
    .id;
    conn.execute(
        "UPDATE issue SET assignee_thread_id = ?1 WHERE id = ?2",
        [STRAY_THREAD, id.as_str()],
    )
    .unwrap();
    let err = self_start::start(&mut conn, &id, NOW + 1).unwrap_err();
    assert_eq!(
        err.code, ISSUE_NOT_SELF_OWNED,
        "带着执行会话的不是本人自己做"
    );
}

#[test]
fn repeated_start_and_stop_record_history_once() {
    let (_dir, mut conn) = db();
    let id = started(&mut conn);
    let again = self_start::start(&mut conn, &id, NOW + 5).unwrap();
    assert_eq!(again.self_started_at, Some(STARTED_AT), "开始时间不被覆盖");
    assert_eq!(again.updated_at, STARTED_AT, "没改就不推进 updated_at");
    assert_eq!(history_count(&conn, &id, hk::SELF_STARTED), 1);
    self_start::stop(&mut conn, &id, NOW + 6).unwrap();
    let idle = self_start::stop(&mut conn, &id, NOW + 7).unwrap();
    assert_eq!(idle.updated_at, NOW + 6);
    assert_eq!(history_count(&conn, &id, hk::SELF_STOPPED), 1);
}

#[test]
fn stop_without_start_writes_nothing() {
    let (_dir, mut conn) = db();
    let id = self_issue(&mut conn);
    let record = self_start::stop(&mut conn, &id, NOW + 1).unwrap();
    assert_eq!(record.updated_at, NOW);
    assert_eq!(history_count(&conn, &id, hk::SELF_STOPPED), 0);
}

#[test]
fn ended_issue_is_rejected() {
    let (_dir, mut conn) = db();
    let id = self_issue(&mut conn);
    lifecycle::close(&mut conn, &id, Outcome::Completed, "", NOW + 1).unwrap();
    let err = self_start::start(&mut conn, &id, NOW + 2).unwrap_err();
    assert_eq!(err.code, ISSUE_STATE);
    let err = self_start::stop(&mut conn, &id, NOW + 2).unwrap_err();
    assert_eq!(err.code, ISSUE_STATE);
}

#[test]
fn colleague_assignee_is_rejected() {
    let (_dir, mut conn) = db();
    let id = self_issue(&mut conn);
    assign_to_colleague(&conn, &id, NOW + 1);
    let err = self_start::start(&mut conn, &id, NOW + 2).unwrap_err();
    assert_eq!(err.code, ISSUE_COLLEAGUE_TRANSITION);
}

#[test]
fn task_received_from_colleague_is_rejected() {
    let (_dir, mut conn) = db();
    let id = self_issue(&mut conn);
    let row = TaskRow {
        issue_id: id.clone(),
        info: IssueColleagueInfo {
            share_uuid: SHARE.to_owned(),
            request_id: "req-1".to_owned(),
            role: ROLE_ASSIGNEE.to_owned(),
            assignee_user_uuid: "me".to_owned(),
            assignee_display: String::new(),
            status: status::ACCEPTED.to_owned(),
            status_at: NOW,
            reason: None,
            reason_code: None,
            suggest_user_uuid: None,
            submitted_summary: None,
            started_at: None,
        },
    };
    upsert(&conn, &row, NOW).unwrap();
    let err = self_start::start(&mut conn, &id, NOW + 1).unwrap_err();
    assert_eq!(err.code, ISSUE_COLLEAGUE_TRANSITION);
    assert_eq!(started_at(&conn, &id), None);
}

/// UB 待办拉回的镜像行只有团队版有；Me 档的守卫总是放行。
#[cfg(not(feature = "me"))]
#[test]
fn read_only_mirror_row_is_rejected_by_guard() {
    let (_dir, mut conn) = db();
    let id = self_issue(&mut conn);
    todo_meta::set_mirror(&conn, &id, Some(sc::SOURCE_TASK), None, None).unwrap();
    let err = ensure_writable(&conn, &id, WriteKind::Execution).unwrap_err();
    assert_eq!(err.code, ISSUE_SYNC_READ_ONLY);
    todo_meta::set_mirror(&conn, &id, None, Some(OTHER_DEVICE), None).unwrap();
    let err = ensure_writable(&conn, &id, WriteKind::Execution).unwrap_err();
    assert_eq!(err.code, ISSUE_SYNC_READ_ONLY);
    assert_eq!(started_at(&conn, &id), None);
    // 守卫在命令层；数据层本身对本人行照常可开始。
    assert!(self_start::start(&mut conn, &id, NOW + 1).is_ok());
}

#[test]
fn reassign_to_self_clears() {
    let (_dir, mut conn) = db();
    let id = started(&mut conn);
    let policy = Policy::current();
    let record = reassign(&conn, &id, &ReassignTarget::SelfUser, &policy, NOW + 2).unwrap();
    assert_eq!(record.self_started_at, None);
    assert_eq!(record.status, IssueStatus::Idle);
}

#[test]
fn reassign_to_agent_clears() {
    let (_dir, mut conn) = db();
    let id = started(&mut conn);
    let target = ReassignTarget::Agent {
        thread_id: "t-2".into(),
        reviewer_kind: None,
        reviewer_thread_id: None,
        max_tier: None,
        allow_exec: false,
    };
    let record = reassign(&conn, &id, &target, &Policy::current(), NOW + 2).unwrap();
    assert_eq!(record.self_started_at, None);
    assert_eq!(record.status, IssueStatus::Queued);
}

#[test]
fn assign_to_colleague_clears() {
    let (_dir, mut conn) = db();
    let id = started(&mut conn);
    assign_to_colleague(&conn, &id, NOW + 2);
    assert_eq!(started_at(&conn, &id), None);
}

#[test]
fn close_clears() {
    let (_dir, mut conn) = db();
    let id = started(&mut conn);
    lifecycle::close(&mut conn, &id, Outcome::Completed, "", NOW + 2).unwrap();
    assert_eq!(started_at(&conn, &id), None);
}

#[test]
fn resume_clears() {
    let (_dir, mut conn) = db();
    let id = started(&mut conn);
    lifecycle::close(&mut conn, &id, Outcome::Completed, "", NOW + 2).unwrap();
    force_started(&conn, &id);
    let record = lifecycle::resume(&mut conn, &id, "", &Policy::current(), NOW + 3).unwrap();
    assert_eq!(record.self_started_at, None);
    assert_eq!(record.status, IssueStatus::Idle, "恢复后回到未开始");
}

#[test]
fn colleague_declined_or_cancelled_back_to_self_clears() {
    for status_name in [status::DECLINED, status::CANCELLED] {
        let (_dir, mut conn) = db();
        let id = self_issue(&mut conn);
        assign_to_colleague(&conn, &id, NOW + 1);
        force_started(&conn, &id);
        let next = state(status_name, "2026-11-05T10:05:00Z");
        apply(&conn, SHARE, &next, NOW + 2).unwrap();
        let record = rows::get(&conn, &id, NOW + 2).unwrap().record;
        assert_eq!(record.assignee_kind, AssigneeKind::SelfUser);
        assert_eq!(record.self_started_at, None, "{status_name}");
        assert_eq!(record.status, IssueStatus::Idle, "{status_name}");
    }
}

#[test]
fn reopen_row_clears() {
    let (_dir, mut conn) = db();
    let id = started(&mut conn);
    lifecycle::close(&mut conn, &id, Outcome::Completed, "", NOW + 2).unwrap();
    force_started(&conn, &id);
    crate::issues::sync_shared::reopen_row(&conn, &id, NOW + 3).unwrap();
    let record = rows::get(&conn, &id, NOW + 3).unwrap().record;
    assert_eq!(record.self_started_at, None);
    assert_eq!(record.status, IssueStatus::Idle);
}

#[test]
fn soft_delete_clears() {
    let (_dir, mut conn) = db();
    let id = started(&mut conn);
    del::delete(&mut conn, &id, NOW + 2).unwrap();
    assert_eq!(started_at(&conn, &id), None);
}
