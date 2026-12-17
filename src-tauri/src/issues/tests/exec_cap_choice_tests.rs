//! 宿主方案 v2：「允许运行命令和联网」= 手动值，没有就用现算的默认值。同事派来、派发人是垂直上级的
//! 默认允许（内存快照，只在读详情时写；过期 / 没带 / 没拉到按「不知道」不允许）；「跟随默认」清掉手动值；
//! 状态带出生效值、默认值与原因、手动值和能否手动改；每次读到关系记一笔审计。

use super::exec_cap_tests::external_issue;
use super::fixtures::{create, db, parents, AGENT, NOW};
use crate::collab_types::task_views::{ShareAssignerRelation, ShareTaskState};
use crate::issues::assigner_relation::{
    age_all, record_fetched, relation, Relation, AUDIT_REASON_FETCH_FAILED, RELATION_SNAPSHOT_TTL,
};
use crate::issues::audit::{count, KIND_ASSIGNER_RELATION, RESULT_DENIED};
use crate::issues::codes::ISSUE_INVALID_INPUT;
use crate::issues::colleague::constants::{status, ROLE_ASSIGNEE, ROLE_ASSIGNER};
use crate::issues::colleague::remote::{apply, apply_fetched};
use crate::issues::exec_cap::{ExecCap, CAP_LOCAL_EDIT, CAP_NO_EXEC};
use crate::issues::exec_cap_choice::{
    ExecChoice, ExecDefaultReason, RELATION_PENDING_HINT, VERTICAL_SUPERIOR_MANUAL_DENY,
};
use crate::issues::exec_cap_derive::{derive_on, Derived};
use crate::issues::exec_cap_release::{clear, release, revoke, state, NOT_EXTERNAL_MESSAGE};
use crate::issues::intake::store::{count_events, event_kind};
use rusqlite::Connection;

const SHARE: &str = "share-superior";

/// 外部任务，并映射成本机收到（或派出）的同事派任务。
fn colleague_issue(conn: &mut Connection, role: &str) -> (String, String) {
    let (intake_id, issue_id) = external_issue(conn);
    conn.execute(
        "INSERT INTO issue_colleague_task (issue_id, share_uuid, request_id, role,
             assignee_user_uuid, status, status_at, created_at, updated_at)
         VALUES (?1, ?2, 'req-1', ?3, 'user-a', ?4, 1, 1, 1)",
        rusqlite::params![issue_id, SHARE, role, status::ACCEPTED],
    )
    .unwrap();
    (intake_id, issue_id)
}

fn superior(value: bool) -> ShareAssignerRelation {
    ShareAssignerRelation {
        is_vertical_superior: value,
        basis: vec!["executive".into()],
    }
}

fn fetched(conn: &Connection, value: bool) {
    record_fetched(conn, SHARE, Ok(Some(&superior(value))), NOW).unwrap();
}

fn cap_of(conn: &Connection) -> Option<ExecCap> {
    derive_on(conn, Some(AGENT), &parents(&[]), NOW).cap()
}

fn reason_of(conn: &Connection, issue_id: &str) -> Option<ExecDefaultReason> {
    state(conn, issue_id).unwrap().default_reason
}

#[test]
fn external_source_defaults_to_deny_and_reports_fields() {
    let (_dir, mut conn) = db();
    let (_intake_id, issue_id) = external_issue(&mut conn);
    let current = state(&conn, &issue_id).unwrap();
    assert_eq!(current.cap.as_deref(), Some(CAP_NO_EXEC));
    assert_eq!(current.applicable, Some(true));
    assert_eq!(current.effective, Some(ExecChoice::Deny));
    assert_eq!(current.default_value, Some(ExecChoice::Deny));
    assert_eq!(
        current.default_reason,
        Some(ExecDefaultReason::ExternalSource)
    );
    assert_eq!(current.manual, None);
    assert_eq!(current.manual_editable, Some(true));

    let json = serde_json::to_value(&current).unwrap();
    assert_eq!(json["defaultReason"], "external_source");
    assert_eq!(json["effective"], "deny");
    assert!(json["manual"].is_null());
}

#[test]
fn local_issue_is_not_applicable_and_clear_is_rejected() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    let current = state(&conn, &issue.id).unwrap();
    assert!(!current.external);
    assert_eq!(current.applicable, Some(false));
    assert_eq!(current.effective, None);
    let error = clear(&conn, &issue.id, NOW).unwrap_err();
    assert_eq!(error.code, ISSUE_INVALID_INPUT);
    assert!(error.message.contains(NOT_EXTERNAL_MESSAGE));
}

#[test]
fn clear_returns_to_default_and_is_idempotent() {
    let (_dir, mut conn) = db();
    let (intake_id, issue_id) = external_issue(&mut conn);
    let untouched = clear(&conn, &issue_id, NOW).unwrap();
    assert_eq!(untouched.manual, None);
    let cleared_events =
        |conn: &Connection| count_events(conn, &intake_id, event_kind::EXEC_CAP_CLEARED).unwrap();
    assert_eq!(cleared_events(&conn), 0);

    release(&conn, &issue_id, NOW).unwrap();
    assert_eq!(cap_of(&conn), Some(ExecCap::LocalEdit));
    let cleared = clear(&conn, &issue_id, NOW).unwrap();
    assert_eq!(cleared.manual, None);
    assert_eq!(cleared.cap.as_deref(), Some(CAP_NO_EXEC));
    assert_eq!(cap_of(&conn), Some(ExecCap::NoExec));
    clear(&conn, &issue_id, NOW).unwrap();
    assert_eq!(cleared_events(&conn), 1);
}

#[test]
fn received_task_from_superior_defaults_to_allow() {
    let (_dir, mut conn) = db();
    let (intake_id, issue_id) = colleague_issue(&mut conn, ROLE_ASSIGNEE);
    assert_eq!(
        reason_of(&conn, &issue_id),
        Some(ExecDefaultReason::RelationUnknown)
    );
    assert_eq!(cap_of(&conn), Some(ExecCap::NoExec));

    fetched(&conn, true);
    let current = state(&conn, &issue_id).unwrap();
    assert_eq!(current.cap.as_deref(), Some(CAP_LOCAL_EDIT));
    assert_eq!(current.default_value, Some(ExecChoice::Allow));
    assert_eq!(
        current.default_reason,
        Some(ExecDefaultReason::VerticalSuperior)
    );
    assert_eq!(current.manual_editable, Some(VERTICAL_SUPERIOR_MANUAL_DENY));
    assert_eq!(cap_of(&conn), Some(ExecCap::LocalEdit));
    assert_eq!(count(&conn, &issue_id, KIND_ASSIGNER_RELATION).unwrap(), 1);

    // 默认允许会随关系变：本人显式「允许」仍记下手动值；再点一次不重复记。
    release(&conn, &issue_id, NOW).unwrap();
    let pinned = release(&conn, &issue_id, NOW).unwrap();
    assert_eq!(pinned.manual, Some(ExecChoice::Allow));
    assert_eq!(
        count_events(&conn, &intake_id, event_kind::EXEC_CAP).unwrap(),
        1
    );
}

/// 关系还不知道（默认不允许）时本人选「不允许」也要记下：关系拉到是上级以后仍不允许。
#[test]
fn explicit_deny_survives_relation_turning_superior() {
    let (_dir, mut conn) = db();
    let (_intake_id, issue_id) = colleague_issue(&mut conn, ROLE_ASSIGNEE);
    let denied = revoke(&conn, &issue_id, NOW).unwrap();
    assert_eq!(denied.manual, Some(ExecChoice::Deny));
    fetched(&conn, true);
    assert_eq!(cap_of(&conn), Some(ExecCap::NoExec));
}

#[test]
fn superior_default_can_be_denied_then_cleared() {
    let (_dir, mut conn) = db();
    let (_intake_id, issue_id) = colleague_issue(&mut conn, ROLE_ASSIGNEE);
    fetched(&conn, true);
    let denied = revoke(&conn, &issue_id, NOW);
    if !VERTICAL_SUPERIOR_MANUAL_DENY {
        assert_eq!(denied.unwrap_err().code, ISSUE_INVALID_INPUT);
        return;
    }
    let denied = denied.unwrap();
    assert_eq!(denied.manual, Some(ExecChoice::Deny));
    assert_eq!(denied.default_value, Some(ExecChoice::Allow));
    assert_eq!(cap_of(&conn), Some(ExecCap::NoExec));
    let cleared = clear(&conn, &issue_id, NOW).unwrap();
    assert_eq!(cleared.effective, Some(ExecChoice::Allow));
    assert_eq!(cap_of(&conn), Some(ExecCap::LocalEdit));
}

/// 过期不沿用旧值；UB 没带关系删掉快照；拉取失败不动快照、只记审计；不是上级按 not_allowlisted。
#[test]
fn expired_missing_failed_and_non_superior_snapshots() {
    let (_dir, mut conn) = db();
    let (_intake_id, issue_id) = colleague_issue(&mut conn, ROLE_ASSIGNEE);
    fetched(&conn, true);
    age_all(RELATION_SNAPSHOT_TTL);
    assert_eq!(relation(&conn, SHARE), Relation::Unknown);
    assert_eq!(
        reason_of(&conn, &issue_id),
        Some(ExecDefaultReason::RelationUnknown)
    );

    fetched(&conn, true);
    record_fetched(&conn, SHARE, Err(()), NOW).unwrap();
    assert_eq!(
        relation(&conn, SHARE),
        Relation::Superior,
        "拉取失败不动未过期的快照"
    );
    record_fetched(&conn, SHARE, Ok(None), NOW).unwrap();
    assert_eq!(relation(&conn, SHARE), Relation::Unknown);

    fetched(&conn, false);
    assert_eq!(
        reason_of(&conn, &issue_id),
        Some(ExecDefaultReason::NotAllowlisted)
    );
    let failed: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM issue_audit WHERE kind = ?1 AND reason = ?2 AND result = ?3",
            [
                KIND_ASSIGNER_RELATION,
                AUDIT_REASON_FETCH_FAILED,
                RESULT_DENIED,
            ],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(failed, 1);
}

/// 关系还没拉到时照常按不允许拒绝，原因里提示稍后重试；拉到「不是上级」后不再提示。
#[test]
fn unknown_relation_denial_says_retry_later() {
    let (_dir, mut conn) = db();
    colleague_issue(&mut conn, ROLE_ASSIGNEE);
    let why = |conn: &Connection| match derive_on(conn, Some(AGENT), &parents(&[]), NOW) {
        Derived::Capped { cap, why, .. } => {
            assert_eq!(cap, ExecCap::NoExec);
            why
        }
        other => panic!("应当封顶：{other:?}"),
    };
    assert!(why(&conn).ends_with(RELATION_PENDING_HINT));
    fetched(&conn, false);
    assert!(!why(&conn).contains(RELATION_PENDING_HINT));
}

/// 快照按本机任务库（企业 + 账号）分开：另一个账号的库里同一个 share_uuid 读不到。
#[test]
fn snapshot_is_scoped_to_the_account_store() {
    let (_dir, mut conn) = db();
    colleague_issue(&mut conn, ROLE_ASSIGNEE);
    fetched(&conn, true);
    let (_other_dir, mut other) = db();
    let (_intake_id, other_issue) = colleague_issue(&mut other, ROLE_ASSIGNEE);
    assert_eq!(relation(&other, SHARE), Relation::Unknown);
    assert_eq!(
        reason_of(&other, &other_issue),
        Some(ExecDefaultReason::RelationUnknown)
    );
}

#[test]
fn sent_task_ignores_relation() {
    let (_dir, mut conn) = db();
    let (_intake_id, issue_id) = colleague_issue(&mut conn, ROLE_ASSIGNER);
    fetched(&conn, true);
    assert_eq!(relation(&conn, SHARE), Relation::Unknown);
    assert_eq!(
        reason_of(&conn, &issue_id),
        Some(ExecDefaultReason::ExternalSource)
    );
    assert_eq!(count(&conn, &issue_id, KIND_ASSIGNER_RELATION).unwrap(), 0);
}

/// 只有读详情的回写记关系（状态没变、被当作旧消息忽略时也记）；改状态回包等走 `apply` 的不记。
#[test]
fn only_fetched_state_records_relation() {
    let (_dir, mut conn) = db();
    colleague_issue(&mut conn, ROLE_ASSIGNEE);
    let next = ShareTaskState {
        request_id: "req-1".into(),
        status: status::ACCEPTED.into(),
        assigner_relation: Some(superior(true)),
        ..ShareTaskState::default()
    };
    apply(&conn, SHARE, &next, NOW).unwrap();
    assert_eq!(relation(&conn, SHARE), Relation::Unknown);
    apply_fetched(&conn, SHARE, &next, NOW).unwrap();
    assert_eq!(relation(&conn, SHARE), Relation::Superior);
}
