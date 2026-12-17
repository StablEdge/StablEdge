//! 分派与参数校验：哪些方法归本族、各归哪一族、声明哪些能力；破坏性写操作缺确认回
//! `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`、缺参数回 `BAD_REQUEST`，都在签令牌之前（什么都不做）。
//!
//! 整份 `AppState` 单测构造不出来，所以校验抽成纯函数（`*_params`）在这里直接测；
//! 写守卫（作用域拒绝）由各 core 的单测覆盖。

use super::*;
use crate::tui_bridge::protocol::issues::methods;
use crate::tui_bridge::protocol::manage::codes::MANAGE_CONFIRM_REQUIRED;
use crate::tui_bridge::protocol::{codes, BridgeError};
use serde_json::json;

const ID: &str = "issue-1";
const USER: &str = "user-1";
const REVISION: i64 = 2;

fn code<T>(result: Result<T, BridgeError>) -> Option<String> {
    result.err().map(|error| error.code)
}

fn confirm_required() -> Option<String> {
    Some(MANAGE_CONFIRM_REQUIRED.to_owned())
}

fn bad_request() -> Option<String> {
    Some(codes::BAD_REQUEST.to_owned())
}

#[test]
fn every_method_is_handled_and_routed_to_its_family() {
    let cases = [
        (methods::ISSUES_LIST, Family::Tasks),
        (methods::ISSUES_DELETE, Family::Tasks),
        (methods::ISSUES_ESCALATION_DECIDE, Family::Tasks),
        (methods::ISSUES_EXT_AUDIT_PENDING_COUNT, Family::Tasks),
        (methods::ISSUES_WRITEBACK_GET, Family::Writeback),
        (methods::ISSUES_WRITEBACK_RETRY, Family::Writeback),
        (methods::ISSUES_EXEC_CAP_GET, Family::ExecCap),
        (methods::ISSUES_EXEC_CAP_RELEASE, Family::ExecCap),
        (methods::QUESTIONS_PENDING_ALL, Family::Questions),
        (methods::QUESTIONS_VOID, Family::Questions),
        (methods::DISPATCH_ALLOWLIST_LIST, Family::Allowlist),
        (methods::DISPATCH_ALLOWLIST_REMOVE, Family::Allowlist),
    ];
    for (method, family) in cases {
        assert!(handles(method), "{method} is handled");
        assert_eq!(family_of(method), Some(family), "{method}");
    }
}

#[test]
fn other_families_are_not_claimed() {
    for method in ["issue_sync.status", "notifications.list", "manage.list"] {
        assert!(!handles(method), "{method}");
        assert_eq!(family_of(method), None);
    }
}

#[test]
fn capabilities_are_declared_in_order() {
    assert_eq!(
        capabilities(),
        vec!["issues.manage", "questions.manage", "dispatch.allowlist"]
    );
}

#[test]
fn stop_and_delete_require_confirm() {
    assert_eq!(
        code(tasks::stop_params(&json!({ "id": ID }))),
        confirm_required()
    );
    assert_eq!(
        code(tasks::delete_params(&json!({ "id": ID, "confirm": false }))),
        confirm_required()
    );
    assert_eq!(
        tasks::stop_params(&json!({ "id": ID, "reason": "dup", "confirm": true })).ok(),
        Some((ID.to_owned(), "dup".to_owned()))
    );
    assert_eq!(
        tasks::delete_params(&json!({ "id": ID, "confirm": true })).ok(),
        Some(ID.to_owned())
    );
}

/// Q196：终端桥只能驳回越档，批准在签令牌之前就拒掉（宿主什么都不做）。
#[test]
fn escalation_approve_is_refused_and_only_deny_passes() {
    let refused = tasks::deny_params(&json!({ "id": ID, "approve": true }));
    assert_eq!(
        code(refused),
        Some("TUI_BRIDGE_ESCALATION_APPROVE_HOST_ONLY".to_owned())
    );
    assert_eq!(
        tasks::deny_params(&json!({ "id": ID, "approve": false })).ok(),
        Some(ID.to_owned())
    );
    assert_eq!(
        code(tasks::deny_params(&json!({ "id": ID }))),
        bad_request()
    );
}

#[test]
fn missing_id_is_a_bad_request_before_confirm() {
    assert_eq!(code(tasks::delete_params(&json!({}))), bad_request());
    assert_eq!(
        code(tasks::stop_params(&json!({ "id": "  ", "confirm": true }))),
        bad_request()
    );
    assert_eq!(code(exec_cap::release_params(&json!({}))), bad_request());
}

#[test]
fn exec_cap_release_requires_confirm() {
    assert_eq!(
        code(exec_cap::release_params(&json!({ "issue_id": ID }))),
        confirm_required()
    );
    assert_eq!(
        exec_cap::release_params(&json!({ "issue_id": ID, "confirm": true })).ok(),
        Some(ID.to_owned())
    );
}

#[test]
fn question_void_requires_confirm_and_full_input() {
    let input = json!({ "id": ID, "reason": "obsolete", "base_revision": REVISION });
    assert_eq!(code(questions::void_params(&input)), confirm_required());
    assert_eq!(
        code(questions::void_params(
            &json!({ "id": ID, "confirm": true })
        )),
        bad_request()
    );
    let mut confirmed = input;
    confirmed["confirm"] = json!(true);
    let parsed = questions::void_params(&confirmed).expect("valid void");
    assert_eq!((parsed.id.as_str(), parsed.base_revision), (ID, REVISION));
}

#[test]
fn allowlist_writes_require_confirm() {
    assert_eq!(
        code(allowlist::set_params(&json!({ "user_uuid": USER }))),
        confirm_required()
    );
    assert_eq!(
        code(allowlist::remove_params(&json!({ "user_uuid": USER }))),
        confirm_required()
    );
    assert_eq!(
        code(allowlist::set_params(
            &json!({ "user_uuid": USER, "expires_at": "soon", "confirm": true })
        )),
        bad_request()
    );
    assert_eq!(
        allowlist::set_params(&json!({ "user_uuid": USER, "confirm": true })).ok(),
        Some((USER.to_owned(), None))
    );
}

#[test]
fn optional_params_default_and_reject_wrong_types() {
    assert_eq!(
        params::optional_bool(&json!({}), params::names::OPEN_ONLY).ok(),
        Some(false)
    );
    assert_eq!(
        code(params::optional_bool(
            &json!({ "open_only": "yes" }),
            params::names::OPEN_ONLY
        )),
        bad_request()
    );
    assert_eq!(
        params::text(&json!({}), params::names::REASON).ok(),
        Some(String::new())
    );
    assert_eq!(
        params::text(&json!({ "body": "  keep  " }), params::names::BODY).ok(),
        Some("  keep  ".to_owned())
    );
}
