//! 0.4.7 P7 Agent 待办计数（head `inbox` 键）：两个计数的口径，以及外部任务会话 fail-closed。

use super::exec_cap_tests::external_issue;
use super::fixtures::{create, create_with, db, AGENT, NOW};
use super::intake_fixtures::{queued_id, save, settings_with, submit, trigger};
use crate::issues::agent_inbox_summary::{guard_local_session, summary, InboxSummary};
use crate::issues::codes::ISSUE_AGENT_INBOX_DENIED;
use crate::issues::constants::AGENT_INBOX_DENIED_MESSAGE;
use crate::issues::intake::types::{IntakeMode, IntakeStrength};
use crate::issues::lifecycle;
use crate::issues::model::Outcome;

#[test]
fn empty_db_counts_zero() {
    let (_dir, conn) = db();
    assert_eq!(summary(&conn, NOW).unwrap(), InboxSummary::default());
}

#[test]
fn pending_intake_counts_as_pending_accept() {
    let (_dir, mut conn) = db();
    save(&conn, &settings_with(IntakeMode::Observe));
    queued_id(submit(&mut conn, false, trigger(IntakeStrength::Explicit)));
    let found = summary(&conn, NOW).unwrap();
    assert_eq!(found.pending_accept, 1);
    assert_eq!(found.overdue, 0);
}

#[test]
fn overdue_counts_only_open_issues_past_due() {
    let (_dir, mut conn) = db();
    create_with(&mut conn, |e| e.due_at = Some(NOW - 1));
    create_with(&mut conn, |e| e.due_at = Some(NOW + 60_000));
    create(&mut conn);
    let ended = create_with(&mut conn, |e| e.due_at = Some(NOW - 1));
    lifecycle::close(&mut conn, &ended.id, Outcome::Closed, "", NOW).unwrap();
    let found = summary(&conn, NOW).unwrap();
    assert_eq!(found.overdue, 1, "只算进行中、截止早于现在的");
    assert_eq!(found.pending_accept, 0);
}

#[test]
fn summary_serializes_two_counts_only() {
    let value = serde_json::to_value(InboxSummary {
        pending_accept: 2,
        overdue: 3,
    })
    .unwrap();
    assert_eq!(
        value,
        serde_json::json!({ "pending_accept": 2, "overdue": 3 })
    );
}

#[test]
fn external_session_is_denied() {
    let (dir, mut conn) = db();
    external_issue(&mut conn);
    let error = guard_local_session(dir.path(), AGENT, AGENT_INBOX_DENIED_MESSAGE).unwrap_err();
    assert_eq!(error.code, ISSUE_AGENT_INBOX_DENIED);
    assert_eq!(error.message, AGENT_INBOX_DENIED_MESSAGE);
}

#[test]
fn blank_thread_with_open_external_is_denied() {
    let (dir, mut conn) = db();
    external_issue(&mut conn);
    let error = guard_local_session(dir.path(), "  ", AGENT_INBOX_DENIED_MESSAGE).unwrap_err();
    assert_eq!(error.code, ISSUE_AGENT_INBOX_DENIED);
}

#[test]
fn local_session_is_allowed() {
    let (dir, mut conn) = db();
    create(&mut conn);
    guard_local_session(dir.path(), AGENT, AGENT_INBOX_DENIED_MESSAGE).unwrap();
}
