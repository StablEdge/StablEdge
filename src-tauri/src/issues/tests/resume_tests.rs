//! 恢复按负责人写回进展：本人任务（本人负责、没有负责对话）回到 Idle，
//! Agent 任务照旧排队，有负责对话的照旧排队并投递恢复说明。

use super::fixtures::*;
use crate::issues::mandate::Policy;
use crate::issues::model::{Activity, AssigneeKind, IssueRecord, IssueStatus, Outcome};
use crate::issues::{delivery, lifecycle, rows};

fn close_and_resume(conn: &mut rusqlite::Connection, id: &str) -> IssueRecord {
    lifecycle::close(conn, id, Outcome::Completed, "", NOW).unwrap();
    lifecycle::resume(conn, id, "", &Policy::current(), NOW).unwrap()
}

fn delivery_rows(conn: &rusqlite::Connection, id: &str) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM issue_delivery WHERE issue_id = ?1",
        [id],
        |row| row.get(0),
    )
    .unwrap()
}

fn set_assignee(conn: &rusqlite::Connection, id: &str, kind: AssigneeKind, thread: Option<&str>) {
    conn.execute(
        "UPDATE issue SET assignee_kind = ?1, assignee_thread_id = ?2 WHERE id = ?3",
        rusqlite::params![kind.as_str(), thread, id],
    )
    .unwrap();
}

#[test]
fn self_issue_resumes_idle_without_delivery() {
    let (_dir, mut conn) = db();
    let issue = create_with(&mut conn, |edit| {
        edit.assignee_kind = AssigneeKind::SelfUser;
        edit.assignee_thread_id = None;
    });
    assert_eq!(issue.status, IssueStatus::Idle);
    let resumed = close_and_resume(&mut conn, &issue.id);
    assert_eq!(resumed.activity, Activity::Idle);
    assert_eq!(resumed.status, IssueStatus::Idle, "回到未开始");
    assert_eq!(delivery_rows(&conn, &issue.id), 0, "本人任务没有投递方");
}

#[test]
fn agent_issue_without_thread_still_resumes_queued() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    set_assignee(&conn, &issue.id, AssigneeKind::Agent, None);
    let resumed = close_and_resume(&mut conn, &issue.id);
    assert_eq!(resumed.activity, Activity::Queued);
    assert_eq!(resumed.status, IssueStatus::Queued);
}

#[test]
fn issue_with_assignee_thread_keeps_queue_and_delivery() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    let first = delivery::claim(&mut conn, AGENT, NOW).unwrap();
    delivery::settle(&mut conn, &first.claim_id.unwrap(), true, NOW).unwrap();
    // 负责人记成本人但仍挂着负责对话：不算本人任务，照旧排队并投递。
    set_assignee(&conn, &issue.id, AssigneeKind::SelfUser, Some(AGENT));
    let resumed = close_and_resume(&mut conn, &issue.id);
    assert_eq!(resumed.activity, Activity::Queued);
    assert_eq!(
        rows::get(&conn, &issue.id, NOW).unwrap().record.status,
        IssueStatus::Queued
    );
    let claim = delivery::claim(&mut conn, AGENT, NOW).unwrap();
    assert!(claim.claim_id.is_some());
    assert!(claim.content.contains("kind=resume"));
}
