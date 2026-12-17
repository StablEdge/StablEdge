//! 收件箱「需要我处理」与交回即认可（Q-161 后续）：同事派给我、交给 Agent 做的任务，我已交回
//! （UB `submitted`）而 Agent 的交付仍是「待验收」时，不进收件箱、不进计数；派生状态不变。
//! 还没交回、对方打回、派出方收到交付这几种照旧算「要我处理」。

use super::fixtures::{create, db, mine, AGENT, NOW};
use crate::issues::agent;
use crate::issues::colleague::constants::{status, ROLE_ASSIGNEE, ROLE_ASSIGNER};
use crate::issues::colleague::model::IssueColleagueInfo;
use crate::issues::colleague::store::{upsert, TaskRow};
use crate::issues::model::IssueStatus;
use crate::issues::{delivery, rows, service};
use rusqlite::Connection;

const SHARE: &str = "s-handed-back";
const REQUEST: &str = "req-handed-back";

fn deliver_all(conn: &mut Connection) {
    loop {
        let claim = delivery::claim(conn, AGENT, NOW).unwrap();
        let Some(claim_id) = claim.claim_id else {
            break;
        };
        delivery::settle(conn, &claim_id, true, NOW).unwrap();
    }
}

/// Agent 已交付、在等本人验收的一条任务。
fn delivered(conn: &mut Connection) -> String {
    let issue = create(conn);
    deliver_all(conn);
    agent::submit(conn, &mine(), &issue.id, "", NOW).unwrap();
    issue.id
}

fn map(conn: &Connection, issue_id: &str, role: &str, remote: &str) {
    let row = TaskRow {
        issue_id: issue_id.to_owned(),
        info: IssueColleagueInfo {
            share_uuid: SHARE.to_owned(),
            request_id: REQUEST.to_owned(),
            role: role.to_owned(),
            assignee_user_uuid: "me".to_owned(),
            assignee_display: String::new(),
            status: remote.to_owned(),
            status_at: NOW,
            reason: None,
            reason_code: None,
            suggest_user_uuid: None,
            submitted_summary: None,
            started_at: None,
        },
    };
    upsert(conn, &row, NOW).unwrap();
}

fn inbox_ids(conn: &Connection) -> (u32, Vec<String>) {
    let inbox = service::inbox(conn, NOW).unwrap();
    assert_eq!(inbox.count as usize, inbox.items.len(), "计数就是列表长度");
    (inbox.count, inbox.items.into_iter().map(|i| i.id).collect())
}

fn host_status(conn: &Connection, id: &str) -> IssueStatus {
    rows::get(conn, id, NOW).unwrap().record.status
}

#[test]
fn handed_back_delivery_is_not_needs_me_but_status_unchanged() {
    let (_dir, mut conn) = db();
    let id = delivered(&mut conn);
    map(&conn, &id, ROLE_ASSIGNEE, status::SUBMITTED);
    assert_eq!(host_status(&conn, &id), IssueStatus::AwaitingReview);
    let record = rows::get(&conn, &id, NOW).unwrap().record;
    assert!(!service::needs_me(&record));
    let (count, ids) = inbox_ids(&conn);
    assert_eq!(count, 0);
    assert!(!ids.contains(&id));
}

#[test]
fn not_yet_handed_back_or_returned_still_needs_me() {
    for remote in [status::ACCEPTED, status::RETURNED] {
        let (_dir, mut conn) = db();
        let id = delivered(&mut conn);
        map(&conn, &id, ROLE_ASSIGNEE, remote);
        let (count, ids) = inbox_ids(&conn);
        assert_eq!(count, 1, "{remote}");
        assert_eq!(ids, vec![id]);
    }
}

#[test]
fn assigner_side_and_plain_delivery_still_need_me() {
    let (_dir, mut conn) = db();
    let plain = delivered(&mut conn);
    let assigner = delivered(&mut conn);
    map(&conn, &assigner, ROLE_ASSIGNER, status::SUBMITTED);
    let (count, ids) = inbox_ids(&conn);
    assert_eq!(count, 2);
    assert!(ids.contains(&plain) && ids.contains(&assigner));
}
