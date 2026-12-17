use super::fixtures::*;
use crate::issues::agent::{self, ReportedActivity};
use crate::issues::codes::{
    ISSUE_ACTOR_NOT_SELF, ISSUE_NOT_ASSIGNED, ISSUE_RESUME_EXPIRED, ISSUE_REVIEWER_IS_ASSIGNEE,
    ISSUE_STOPPED,
};
use crate::issues::constants::{DELIVERY_MAX_ATTEMPTS, RESUME_WINDOW_MS};
use crate::issues::mandate::{Actor, Policy};
use crate::issues::model::{DeliveryKind, IssueStatus, Outcome, ReviewerKind};
use crate::issues::review::{self, Reviewer};
use crate::issues::{delivery, lifecycle, recovery, rows, service};

fn status(conn: &rusqlite::Connection, id: &str) -> IssueStatus {
    rows::get(conn, id, NOW).unwrap().record.status
}

fn deliver_all(conn: &mut rusqlite::Connection, thread: &str) -> Vec<String> {
    let mut bodies = Vec::new();
    loop {
        let claim = delivery::claim(conn, thread, NOW).unwrap();
        let Some(claim_id) = claim.claim_id else {
            break;
        };
        bodies.push(claim.content);
        delivery::settle(conn, &claim_id, true, NOW).unwrap();
    }
    bodies
}

#[test]
fn dispatch_queues_then_runs_after_delivery() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    assert_eq!(issue.status, IssueStatus::Queued);
    let bodies = deliver_all(&mut conn, AGENT);
    assert_eq!(bodies.len(), 1);
    assert!(bodies[0].contains(&format!("issue={}", issue.id)));
    assert!(bodies[0].contains("kind=initial"));
    assert!(bodies[0].contains("来源=本人派发的任务"));
    assert_eq!(status(&conn, &issue.id), IssueStatus::Running);
}

#[test]
fn inbox_count_equals_list_and_only_needs_me() {
    let (_dir, mut conn) = db();
    let asking = create(&mut conn);
    let blocked = create(&mut conn);
    let quiet = create(&mut conn);
    deliver_all(&mut conn, AGENT);
    agent::ask(&conn, &mine(), &asking.id, "用哪个分支？", NOW).unwrap();
    agent::report(
        &conn,
        &mine(),
        &blocked.id,
        ReportedActivity::Blocked,
        "缺权限",
        NOW,
    )
    .unwrap();
    let inbox = service::inbox(&conn, NOW).unwrap();
    assert_eq!(inbox.count as usize, inbox.items.len());
    let ids: Vec<&str> = inbox.items.iter().map(|i| i.id.as_str()).collect();
    assert!(ids.contains(&asking.id.as_str()) && ids.contains(&blocked.id.as_str()));
    assert!(!ids.contains(&quiet.id.as_str()));
    assert!(inbox.items.iter().all(|i| i.status.needs_me()));
    lifecycle::reply(&mut conn, &asking.id, "main", NOW + 1).unwrap();
    let inbox = service::inbox(&conn, NOW + 1).unwrap();
    assert_eq!(inbox.count, 1);
    assert_eq!(inbox.items.len(), 1);
}

#[test]
fn agent_reviewer_must_differ_from_assignee() {
    let (_dir, mut conn) = db();
    let mut same = input();
    same.reviewer_kind = Some(ReviewerKind::Agent);
    same.reviewer_thread_id = Some(AGENT.into());
    let err = lifecycle::create(&mut conn, &same, &Policy::current(), NOW).unwrap_err();
    assert_eq!(err.code, ISSUE_REVIEWER_IS_ASSIGNEE);

    let issue = create_with(&mut conn, agent_review);
    deliver_all(&mut conn, AGENT);
    agent::submit(&mut conn, &mine(), &issue.id, "做完了", NOW).unwrap();
    assert_eq!(status(&conn, &issue.id), IssueStatus::AwaitingAgentReview);
    let err = agent::review(
        &mut conn,
        &mine(),
        &issue.id,
        true,
        "",
        &Policy::current(),
        NOW,
    )
    .unwrap_err();
    assert_eq!(err.code, ISSUE_REVIEWER_IS_ASSIGNEE);
    // 挂在执行会话下的子代理（归属链含执行会话）也不能验收。
    let nested = vec![REVIEWER.to_owned(), AGENT.to_owned()];
    let err = agent::review(
        &mut conn,
        &nested,
        &issue.id,
        true,
        "",
        &Policy::current(),
        NOW,
    )
    .unwrap_err();
    assert_eq!(err.code, ISSUE_REVIEWER_IS_ASSIGNEE);
    let err = agent::review(
        &mut conn,
        &["thread-other".to_owned()],
        &issue.id,
        true,
        "",
        &Policy::current(),
        NOW,
    )
    .unwrap_err();
    assert_eq!(err.code, ISSUE_NOT_ASSIGNED);
    // 验收会话收到的是验收请求。
    let bodies = deliver_all(&mut conn, REVIEWER);
    assert!(bodies[0].contains("kind=review_request"));
    agent::review(
        &mut conn,
        &[REVIEWER.to_owned()],
        &issue.id,
        false,
        "缺测试",
        &Policy::current(),
        NOW,
    )
    .unwrap();
    assert_eq!(
        status(&conn, &issue.id),
        IssueStatus::Queued,
        "打回意见排队待投"
    );
    let bodies = deliver_all(&mut conn, AGENT);
    assert!(bodies[0].contains("kind=review_rejected") && bodies[0].contains("缺测试"));
    agent::submit(&mut conn, &mine(), &issue.id, "补了", NOW).unwrap();
    let done = agent::review(
        &mut conn,
        &[REVIEWER.to_owned()],
        &issue.id,
        true,
        "好",
        &Policy::current(),
        NOW,
    )
    .unwrap();
    assert_eq!(done.outcome, Some(Outcome::Completed));
    let kinds: Vec<String> = rows::history(&conn, &issue.id)
        .unwrap()
        .into_iter()
        .map(|h| h.kind)
        .collect();
    assert!(
        kinds.contains(&"review_rejected".to_owned())
            && kinds.contains(&"review_accepted".to_owned())
    );
}

#[test]
fn human_review_accepts() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    deliver_all(&mut conn, AGENT);
    agent::submit(&mut conn, &mine(), &issue.id, "", NOW).unwrap();
    assert_eq!(status(&conn, &issue.id), IssueStatus::AwaitingReview);
    let done = review::review(
        &mut conn,
        &issue.id,
        &Reviewer::SelfUser,
        true,
        "",
        &Policy::current(),
        NOW,
    )
    .unwrap();
    assert_eq!(done.status, IssueStatus::Ended);
}

#[test]
fn stopped_issue_cannot_be_woken() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    lifecycle::stop(&mut conn, &issue.id, "不做了", NOW).unwrap();
    assert!(deliver_all(&mut conn, AGENT).is_empty(), "未送出的投递作废");
    let err = delivery::enqueue(
        &conn,
        &Actor::SelfUser,
        &issue.id,
        AGENT,
        DeliveryKind::Supplement,
        "醒醒",
        NOW,
    )
    .unwrap_err();
    assert_eq!(err.code, ISSUE_STOPPED);
    let err = lifecycle::resume(&mut conn, &issue.id, "", &Policy::current(), NOW).unwrap_err();
    assert_eq!(err.code, ISSUE_STOPPED);
    assert!(
        crate::issues::mandate::latest(&conn, &issue.id)
            .unwrap()
            .unwrap()
            .revoked
    );
}

#[test]
fn resume_within_window_only() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    lifecycle::close(&mut conn, &issue.id, Outcome::Closed, "", NOW).unwrap();
    let err = lifecycle::resume(
        &mut conn,
        &issue.id,
        "",
        &Policy::current(),
        NOW + RESUME_WINDOW_MS + 1,
    )
    .unwrap_err();
    assert_eq!(err.code, ISSUE_RESUME_EXPIRED);
    lifecycle::resume(&mut conn, &issue.id, "继续", &Policy::current(), NOW).unwrap();
    let bodies = deliver_all(&mut conn, AGENT);
    assert!(bodies
        .iter()
        .any(|b| b.contains("kind=resume") && b.contains("继续")));
}

#[test]
fn non_self_actor_delivery_is_rejected() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    for actor in [Actor::SourcePerson("alice".into()), Actor::Cli("x".into())] {
        let err = delivery::enqueue(
            &conn,
            &actor,
            &issue.id,
            AGENT,
            DeliveryKind::Supplement,
            "hi",
            NOW,
        )
        .unwrap_err();
        assert_eq!(err.code, ISSUE_ACTOR_NOT_SELF);
    }
}

#[test]
fn delivery_backoff_then_failed_status() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    let mut now = NOW;
    for _ in 0..DELIVERY_MAX_ATTEMPTS {
        let claim = delivery::claim(&mut conn, AGENT, now).unwrap();
        let Some(claim_id) = claim.claim_id else {
            now = claim.retry_at.unwrap();
            continue;
        };
        delivery::settle(&mut conn, &claim_id, false, now).unwrap();
        let retry = delivery::claim(&mut conn, AGENT, now).unwrap();
        assert!(retry.claim_id.is_none());
        now = retry.retry_at.unwrap_or(now);
    }
    assert_eq!(
        rows::get(&conn, &issue.id, now).unwrap().record.status,
        IssueStatus::DeliveryFailed
    );
    let threads = delivery::retry_failed(&conn, &issue.id, now).unwrap();
    assert_eq!(threads, vec![AGENT.to_owned()]);
    assert_eq!(
        rows::get(&conn, &issue.id, now).unwrap().record.status,
        IssueStatus::Queued
    );
}

#[test]
fn host_restart_marks_and_watermark_prevents_duplicates() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    deliver_all(&mut conn, AGENT);
    let threads = recovery::on_first_open(&mut conn, &Policy::current(), NOW).unwrap();
    assert_eq!(threads, vec![AGENT.to_owned()]);
    assert!(
        rows::get(&conn, &issue.id, NOW)
            .unwrap()
            .record
            .host_restarted
    );
    // 再「重启」一次：恢复说明还没送出，不重复排。
    recovery::on_first_open(&mut conn, &Policy::current(), NOW).unwrap();
    let bodies = deliver_all(&mut conn, AGENT);
    assert_eq!(bodies.len(), 1);
    assert!(bodies[0].contains("kind=resume"));
    assert!(
        !rows::get(&conn, &issue.id, NOW)
            .unwrap()
            .record
            .host_restarted
    );
    // 已送达的 seq 在水位以下：认领被释放后不会再投一次。
    conn.execute("UPDATE issue_delivery SET state = 'pending'", [])
        .unwrap();
    assert!(deliver_all(&mut conn, AGENT).is_empty());
}

#[test]
fn deleting_thread_keeps_issue_and_marks_link() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    let touched = recovery::on_thread_deleted(&mut conn, AGENT, NOW).unwrap();
    assert_eq!(touched, vec![issue.id.clone()]);
    let detail = service::detail(&conn, &issue.id, NOW).unwrap();
    assert!(detail.links.iter().any(|l| l.value == AGENT && l.deleted));
    assert!(deliver_all(&mut conn, AGENT).is_empty());
}

#[test]
fn accounts_do_not_see_each_other() {
    let (_a, mut conn_a) = db();
    let (_b, conn_b) = db();
    let issue = create(&mut conn_a);
    assert!(rows::find(&conn_b, &issue.id, NOW).unwrap().is_none());
    assert!(rows::list(&conn_b, false, NOW).unwrap().is_empty());
}

#[test]
fn agent_only_touches_own_issues() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    let others = vec!["thread-x".to_owned()];
    let err = agent::note(&conn, &others, &issue.id, "hi", NOW).unwrap_err();
    assert_eq!(err.code, ISSUE_NOT_ASSIGNED);
    assert!(agent::list_mine(&conn, &others, NOW).unwrap().is_empty());
    assert_eq!(agent::list_mine(&conn, &mine(), NOW).unwrap().len(), 1);
}
