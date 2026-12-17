//! `issue_progress`（Q175 ③b）：有计划、全部完成、旧格式兜底、没有负责对话。

use super::fixtures::*;
use crate::issues::model::AssigneeKind;
use crate::issues::progress::{self, IssueStepStatus, PROGRESS_STEPS_MAX};
use crate::storage::db::{open_user_db, thread_content};
use rusqlite::Connection;
use serde_json::{json, Value};

const LATER: i64 = NOW + 60_000;

fn user_db(dir: &tempfile::TempDir) -> Connection {
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at) VALUES (?1, ?1, '{}', 0)",
        [AGENT],
    )
    .unwrap();
    conn
}

fn todo_seg(id: &str, seq: i64, at: i64, todos: Value) -> Value {
    json!({
        "id": id, "seqNo": seq, "createdAt": at, "segType": "todo_list",
        "role": "assistant", "content": "", "metadata": { "todos": todos }
    })
}

fn text_seg(id: &str, seq: i64, at: i64) -> Value {
    json!({ "id": id, "seqNo": seq, "createdAt": at, "segType": "assistant_final", "content": "好" })
}

fn todo(content: &str, status: &str) -> Value {
    json!({ "id": content, "content": content, "activeForm": content, "status": status })
}

#[test]
fn reports_done_over_total_from_the_latest_plan() {
    let (dir, mut issues) = db();
    let users = user_db(&dir);
    let issue = create(&mut issues);
    let old = todo_seg("t1", 1, NOW, json!([todo("旧计划", "pending")]));
    let latest = todo_seg(
        "t2",
        3,
        NOW + 1_000,
        json!([
            todo("读需求", "completed"),
            todo("抓取 A 家", "in_progress"),
            todo("汇总", "pending")
        ]),
    );
    thread_content::write_segments(
        &users,
        AGENT,
        &[old, text_seg("a", 2, NOW), latest, text_seg("b", 4, LATER)],
    )
    .unwrap();

    let got = progress::read(&issues, Some(&users), &issue.id, NOW).unwrap();
    assert_eq!((got.done, got.total), (1, 3));
    assert_eq!(got.steps[0].title, "读需求");
    assert_eq!(got.steps[1].status, IssueStepStatus::InProgress);
    assert_eq!(got.steps[2].status, IssueStepStatus::Pending);
    assert_eq!(got.last_activity_at, LATER);
}

#[test]
fn all_completed_counts_every_step() {
    let (dir, mut issues) = db();
    let users = user_db(&dir);
    let issue = create(&mut issues);
    let plan = todo_seg(
        "t1",
        1,
        NOW,
        json!([todo("一", "completed"), todo("二", "completed")]),
    );
    thread_content::write_segments(&users, AGENT, &[plan]).unwrap();

    let got = progress::read(&issues, Some(&users), &issue.id, NOW).unwrap();
    assert_eq!((got.done, got.total), (2, 2));
    assert!(got
        .steps
        .iter()
        .all(|s| s.status == IssueStepStatus::Completed));
}

#[test]
fn long_plans_list_at_most_the_cap_but_count_all() {
    let (dir, mut issues) = db();
    let users = user_db(&dir);
    let issue = create(&mut issues);
    let items: Vec<Value> = (0..PROGRESS_STEPS_MAX + 5)
        .map(|n| todo(&format!("步骤 {n}"), "completed"))
        .collect();
    thread_content::write_segments(&users, AGENT, &[todo_seg("t1", 1, NOW, json!(items))]).unwrap();

    let got = progress::read(&issues, Some(&users), &issue.id, NOW).unwrap();
    assert_eq!(got.total as usize, PROGRESS_STEPS_MAX + 5);
    assert_eq!(got.steps.len(), PROGRESS_STEPS_MAX);
}

#[test]
fn malformed_plan_falls_back_to_last_activity_only() {
    let (dir, mut issues) = db();
    let users = user_db(&dir);
    let issue = create(&mut issues);
    // 旧版清单：todos 不是数组 / 条目没有合法 status，都不报错，只回时间。
    let broken = json!({
        "id": "t1", "seqNo": 1, "createdAt": LATER, "segType": "todo_list",
        "metadata": { "todos": "读需求" }
    });
    thread_content::write_segments(&users, AGENT, &[broken]).unwrap();
    let got = progress::read(&issues, Some(&users), &issue.id, NOW).unwrap();
    assert_eq!((got.done, got.total), (0, 0));
    assert!(got.steps.is_empty());
    assert_eq!(got.last_activity_at, LATER);

    let unknown = todo_seg(
        "t1",
        1,
        LATER,
        json!([{ "content": "x", "status": "done" }]),
    );
    assert!(progress::parse_todo_segment(&unknown).is_none());
}

#[test]
fn legacy_single_row_content_is_still_read() {
    let (dir, mut issues) = db();
    let users = user_db(&dir);
    let issue = create(&mut issues);
    let content = json!([todo_seg(
        "t1",
        1,
        LATER,
        json!([todo("一", "completed"), todo("二", "pending")])
    )]);
    users
        .execute(
            "INSERT INTO segment (id, thread_id, content_json, created_at) VALUES (?1, ?1, ?2, '1')",
            rusqlite::params![AGENT, content.to_string()],
        )
        .unwrap();

    let got = progress::read(&issues, Some(&users), &issue.id, NOW).unwrap();
    assert_eq!((got.done, got.total), (1, 2));
    assert_eq!(got.last_activity_at, LATER);
}

#[test]
fn no_plan_reported_returns_only_last_activity() {
    let (dir, mut issues) = db();
    let users = user_db(&dir);
    let issue = create(&mut issues);
    thread_content::write_segments(&users, AGENT, &[text_seg("a", 1, LATER)]).unwrap();

    let got = progress::read(&issues, Some(&users), &issue.id, NOW).unwrap();
    assert_eq!((got.done, got.total), (0, 0));
    assert_eq!(got.last_activity_at, LATER);
}

#[test]
fn without_assignee_thread_uses_issue_activity_time() {
    let (dir, mut issues) = db();
    let users = user_db(&dir);
    let issue = create_with(&mut issues, |input| {
        input.assignee_kind = AssigneeKind::SelfUser;
        input.assignee_thread_id = None;
    });

    let got = progress::read(&issues, Some(&users), &issue.id, NOW).unwrap();
    assert_eq!((got.done, got.total), (0, 0));
    assert_eq!(got.last_activity_at, issue.activity_at);
    // user.db 打不开时同样降级。
    let agent_issue = create(&mut issues);
    let got = progress::read(&issues, None, &agent_issue.id, NOW).unwrap();
    assert_eq!(got.total, 0);
}

#[test]
fn unknown_issue_is_not_found() {
    let (_dir, issues) = db();
    let error = progress::read(&issues, None, "missing", NOW).unwrap_err();
    assert_eq!(error.code, crate::issues::codes::ISSUE_NOT_FOUND);
}
