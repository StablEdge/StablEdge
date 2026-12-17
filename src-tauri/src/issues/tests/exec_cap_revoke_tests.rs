//! 外部任务执行封顶的「收回」（`issue_exec_cap_revoke`）：放开后可收回到 `no_exec`，按最新一条
//! 事件定状态（同一毫秒按写入先后），没放开时收回不记事件，非外部任务拒绝。

use super::exec_cap_tests::external_issue;
use super::fixtures::{create, db, parents, AGENT, NOW};
use crate::issues::codes::ISSUE_INVALID_INPUT;
use crate::issues::exec_cap::{ExecCap, CAP_LOCAL_EDIT, CAP_NO_EXEC};
use crate::issues::exec_cap_derive::{derive_on, released};
use crate::issues::exec_cap_release::{release, revoke, NOT_EXTERNAL_MESSAGE};
use crate::issues::intake::store::{count_events, event_kind};

#[test]
fn revoke_after_release_caps_again_and_release_reopens() {
    let (_dir, mut conn) = db();
    let (_intake_id, issue_id) = external_issue(&mut conn);
    let tree = parents(&[]);

    let opened = release(&conn, &issue_id, NOW).unwrap();
    assert_eq!(opened.cap.as_deref(), Some(CAP_LOCAL_EDIT));
    assert_eq!(
        derive_on(&conn, Some(AGENT), &tree, NOW).cap(),
        Some(ExecCap::LocalEdit)
    );

    let capped = revoke(&conn, &issue_id, NOW).unwrap();
    assert_eq!(capped.cap.as_deref(), Some(CAP_NO_EXEC));
    assert!(!released(&conn, &issue_id).unwrap());
    assert_eq!(
        derive_on(&conn, Some(AGENT), &tree, NOW).cap(),
        Some(ExecCap::NoExec)
    );

    let reopened = release(&conn, &issue_id, NOW).unwrap();
    assert_eq!(reopened.cap.as_deref(), Some(CAP_LOCAL_EDIT));
    assert!(released(&conn, &issue_id).unwrap());
}

/// 放开、收回、再放开都在同一毫秒：按写入先后取最新一条，不因 `at` 相同而乱序。
#[test]
fn same_millisecond_events_follow_write_order() {
    let (_dir, mut conn) = db();
    let (_intake_id, issue_id) = external_issue(&mut conn);
    release(&conn, &issue_id, NOW).unwrap();
    revoke(&conn, &issue_id, NOW).unwrap();
    assert!(!released(&conn, &issue_id).unwrap());
    release(&conn, &issue_id, NOW).unwrap();
    assert!(released(&conn, &issue_id).unwrap());
}

/// 后写的收回即使带着更早的时间（本机时钟回拨），也以它为准。
#[test]
fn later_revoke_wins_even_with_earlier_timestamp() {
    let (_dir, mut conn) = db();
    let (_intake_id, issue_id) = external_issue(&mut conn);
    release(&conn, &issue_id, NOW).unwrap();
    revoke(&conn, &issue_id, NOW - 1).unwrap();
    assert!(!released(&conn, &issue_id).unwrap());
}

#[test]
fn revoke_without_release_is_idempotent_and_writes_nothing() {
    let (_dir, mut conn) = db();
    let (intake_id, issue_id) = external_issue(&mut conn);
    let first = revoke(&conn, &issue_id, NOW).unwrap();
    assert_eq!(first.cap.as_deref(), Some(CAP_NO_EXEC));
    assert_eq!(revoke(&conn, &issue_id, NOW).unwrap(), first);
    let revoked = count_events(&conn, &intake_id, event_kind::EXEC_CAP_REVOKED).unwrap();
    assert_eq!(revoked, 0);

    release(&conn, &issue_id, NOW).unwrap();
    revoke(&conn, &issue_id, NOW).unwrap();
    revoke(&conn, &issue_id, NOW).unwrap();
    let revoked = count_events(&conn, &intake_id, event_kind::EXEC_CAP_REVOKED).unwrap();
    assert_eq!(revoked, 1, "已收回的不重复记");
}

#[test]
fn revoke_on_local_issue_is_rejected() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    let error = revoke(&conn, &issue.id, NOW).unwrap_err();
    assert_eq!(error.code, ISSUE_INVALID_INPUT);
    assert!(error.message.contains(NOT_EXTERNAL_MESSAGE));
}
