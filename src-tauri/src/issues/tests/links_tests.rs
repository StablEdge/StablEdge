//! 任务关联：提醒防重复转换、来源落库、分支名认任务、合并 / 提交回报自动写关联。

use super::fixtures::*;
use crate::issues::codes::{ISSUE_ALREADY_CONVERTED, ISSUE_INVALID_INPUT};
use crate::issues::constants::{history_kind as hk, ISSUE_REMINDER_LINK_PREFIX};
use crate::issues::lifecycle;
use crate::issues::links::{self, Delivered};
use crate::issues::mandate::Policy;
use crate::issues::model::{AssigneeKind, IssueLink, IssueSource, LinkKind};
use crate::issues::rows;

const REMINDER_ID: &str = "turn-withdraw-failed:thread-a";
const BRANCH: &str = "task-0011aabb";
const COMMIT: &str = "0123456789abcdef";

fn reminder_link() -> IssueLink {
    IssueLink {
        kind: LinkKind::Reminder,
        value: format!("{ISSUE_REMINDER_LINK_PREFIX}{REMINDER_ID}"),
        deleted: false,
    }
}

fn from_reminder(edit: &mut crate::issues::model::IssueCreateInput) {
    edit.source = Some(IssueSource::SystemReminder);
    edit.links = vec![reminder_link()];
}

fn self_owned(edit: &mut crate::issues::model::IssueCreateInput) {
    edit.assignee_kind = AssigneeKind::SelfUser;
    edit.assignee_thread_id = None;
}

fn linked_count(conn: &rusqlite::Connection, id: &str) -> usize {
    rows::history(conn, id)
        .unwrap()
        .iter()
        .filter(|h| h.kind == hk::LINKED)
        .count()
}

fn has_link(conn: &rusqlite::Connection, id: &str, kind: LinkKind, value: &str) -> bool {
    rows::links(conn, id)
        .unwrap()
        .iter()
        .any(|l| l.kind == kind && l.value == value)
}

#[test]
fn source_defaults_to_manual_and_records_reminder() {
    let (_dir, mut conn) = db();
    let manual = create(&mut conn);
    assert_eq!(
        rows::get(&conn, &manual.id, NOW).unwrap().record.source,
        IssueSource::Manual.as_str()
    );
    let converted = create_with(&mut conn, from_reminder);
    assert_eq!(
        rows::get(&conn, &converted.id, NOW).unwrap().record.source,
        IssueSource::SystemReminder.as_str()
    );
    assert!(has_link(
        &conn,
        &converted.id,
        LinkKind::Reminder,
        &reminder_link().value
    ));
}

#[test]
fn same_reminder_twice_is_rejected_with_existing_id() {
    let (_dir, mut conn) = db();
    let first = create_with(&mut conn, from_reminder);
    let mut again = input();
    from_reminder(&mut again);
    let error = lifecycle::create(&mut conn, &again, &Policy::current(), NOW).unwrap_err();
    assert_eq!(error.code, ISSUE_ALREADY_CONVERTED);
    assert_eq!(error.key.as_deref(), Some(first.id.as_str()));
}

#[test]
fn reminder_link_without_prefix_is_invalid() {
    let (_dir, mut conn) = db();
    let mut value = input();
    value.links = vec![IssueLink {
        kind: LinkKind::Reminder,
        value: REMINDER_ID.into(),
        deleted: false,
    }];
    let error = lifecycle::create(&mut conn, &value, &Policy::current(), NOW).unwrap_err();
    assert_eq!(error.code, ISSUE_INVALID_INPUT);
}

#[test]
fn branch_prefix_is_read_from_short_and_full_names() {
    assert_eq!(
        links::issue_prefix_in_branch("issue-0a1b2c3d-9f9f9f9f"),
        Some("0a1b2c3d")
    );
    assert_eq!(
        links::issue_prefix_in_branch("stabledge/07e052f0/issue-0a1b2c3d-9f9f9f9f"),
        Some("0a1b2c3d")
    );
    assert_eq!(links::issue_prefix_in_branch("task-0a1b2c3d"), None);
    assert_eq!(links::issue_prefix_in_branch("issue-0a1b"), None);
    assert_eq!(links::issue_prefix_in_branch("issue-zzzzzzzz-1"), None);
}

#[test]
fn record_links_open_issue_on_chain_once() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    let delivered = Delivered {
        branches: vec![BRANCH.into()],
        commit: Some(COMMIT.into()),
    };
    let touched = links::record(&mut conn, &mine(), &delivered, NOW).unwrap();
    assert_eq!(touched, vec![issue.id.clone()]);
    assert!(has_link(&conn, &issue.id, LinkKind::Branch, BRANCH));
    assert!(has_link(&conn, &issue.id, LinkKind::Commit, COMMIT));
    assert_eq!(linked_count(&conn, &issue.id), 1);
    let again = links::record(&mut conn, &mine(), &delivered, NOW).unwrap();
    assert!(again.is_empty());
    assert_eq!(linked_count(&conn, &issue.id), 1);
}

#[test]
fn record_finds_issue_by_branch_prefix() {
    let (_dir, mut conn) = db();
    let issue = create_with(&mut conn, self_owned);
    let prefix: String = issue.id.replace('-', "").chars().take(8).collect();
    let branch = format!("stabledge/07e052f0/issue-{prefix}-9f9f9f9f");
    let delivered = Delivered {
        branches: vec![branch.clone()],
        commit: None,
    };
    let touched = links::record(&mut conn, &[], &delivered, NOW).unwrap();
    assert_eq!(touched, vec![issue.id.clone()]);
    assert!(has_link(&conn, &issue.id, LinkKind::Branch, &branch));
}

#[test]
fn ambiguous_branch_prefix_links_nothing() {
    let (_dir, mut conn) = db();
    let a = create_with(&mut conn, self_owned);
    let b = create_with(&mut conn, self_owned);
    conn.pragma_update(None, "foreign_keys", false).unwrap();
    for (old, new) in [(&a.id, "0a1b2c3d-0000"), (&b.id, "0a1b2c3d-1111")] {
        conn.execute(
            "UPDATE issue SET id = ?1 WHERE id = ?2",
            [new, old.as_str()],
        )
        .unwrap();
    }
    let delivered = Delivered {
        branches: vec!["issue-0a1b2c3d-9f9f9f9f".into()],
        commit: None,
    };
    let touched = links::record(&mut conn, &[], &delivered, NOW).unwrap();
    assert!(touched.is_empty());
}

#[test]
fn record_ignores_unrelated_threads() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    let delivered = Delivered {
        branches: vec![BRANCH.into()],
        commit: None,
    };
    let touched = links::record(&mut conn, &["thread-other".to_owned()], &delivered, NOW).unwrap();
    assert!(touched.is_empty());
    assert!(!has_link(&conn, &issue.id, LinkKind::Branch, BRANCH));
}
