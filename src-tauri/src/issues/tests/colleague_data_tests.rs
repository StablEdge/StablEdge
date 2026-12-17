//! 同事接手（Q175-D6）的数据层：`url` 关联的上限与 https 校验、同事负责人不能直接新建、
//! 同事负责的任务恢复后回到 Idle。

use super::fixtures::*;
use crate::issues::codes::{ISSUE_INVALID_INPUT, ISSUE_TEXT_TOO_LONG};
use crate::issues::colleague::constants::URL_LINK_VALUE_MAX_CHARS;
use crate::issues::constants::{LINKS_MAX, LINK_VALUE_MAX_CHARS};
use crate::issues::lifecycle;
use crate::issues::mandate::Policy;
use crate::issues::model::{Activity, AssigneeKind, IssueLink, LinkKind};

fn link(kind: LinkKind, value: String) -> IssueLink {
    IssueLink {
        kind,
        value,
        deleted: false,
    }
}

fn url_of_len(len: usize) -> String {
    let head = "https://example.com/";
    format!("{head}{}", "a".repeat(len - head.len()))
}

fn create_with_links(links: Vec<IssueLink>) -> Result<String, &'static str> {
    let (_dir, mut conn) = db();
    let mut value = input();
    value.links = links;
    lifecycle::create(&mut conn, &value, &Policy::current(), NOW)
        .map(|issue| issue.id)
        .map_err(|error| error.code)
}

#[test]
fn url_kind_string_is_stable() {
    assert_eq!(LinkKind::Url.as_str(), "url");
    assert_eq!(LinkKind::parse("url"), Some(LinkKind::Url));
    assert_eq!(AssigneeKind::Colleague.as_str(), "colleague");
    assert_eq!(
        AssigneeKind::parse("colleague"),
        Some(AssigneeKind::Colleague)
    );
}

#[test]
fn url_link_accepts_max_and_rejects_one_more() {
    assert_eq!(URL_LINK_VALUE_MAX_CHARS, 2_048);
    let ok = url_of_len(URL_LINK_VALUE_MAX_CHARS);
    assert!(create_with_links(vec![link(LinkKind::Url, ok)]).is_ok());
    let long = url_of_len(URL_LINK_VALUE_MAX_CHARS + 1);
    assert_eq!(
        create_with_links(vec![link(LinkKind::Url, long)]),
        Err(ISSUE_TEXT_TOO_LONG)
    );
}

#[test]
fn other_kinds_keep_their_limit() {
    let over = "b".repeat(LINK_VALUE_MAX_CHARS + 1);
    for kind in [LinkKind::Branch, LinkKind::External, LinkKind::Pr] {
        assert_eq!(
            create_with_links(vec![link(kind, over.clone())]),
            Err(ISSUE_TEXT_TOO_LONG),
            "{kind:?}"
        );
    }
    assert!(create_with_links(vec![link(
        LinkKind::Branch,
        "b".repeat(LINK_VALUE_MAX_CHARS)
    )])
    .is_ok());
    const { assert!(LINKS_MAX >= 1) };
}

#[test]
fn url_link_must_be_https_with_host() {
    for bad in [
        "http://example.com/a",
        "ftp://example.com/a",
        "https://",
        "file:///C:/a.txt",
        "not a url",
        "stabledge://share/x",
    ] {
        assert_eq!(
            create_with_links(vec![link(LinkKind::Url, bad.into())]),
            Err(ISSUE_INVALID_INPUT),
            "{bad}"
        );
    }
}

#[test]
fn colleague_assignee_cannot_be_created_directly() {
    let (_dir, mut conn) = db();
    let mut value = input();
    value.assignee_kind = AssigneeKind::Colleague;
    value.assignee_thread_id = None;
    let error = lifecycle::create(&mut conn, &value, &Policy::current(), NOW).unwrap_err();
    assert_eq!(error.code, ISSUE_INVALID_INPUT);
}

#[test]
fn colleague_owned_issue_resumes_idle() {
    let (_dir, mut conn) = db();
    let mut issue = create(&mut conn);
    issue.assignee_kind = AssigneeKind::Colleague;
    issue.assignee_thread_id = None;
    assert_eq!(issue.resumed_as(), Activity::Idle);
    issue.assignee_kind = AssigneeKind::Agent;
    issue.assignee_thread_id = Some(AGENT.into());
    assert_eq!(issue.resumed_as(), Activity::Queued);
}
