use serde_json::json;

use super::*;

#[test]
fn logged_in_is_settled() {
    assert!(restore_settled(
        &json!({ "logged_in": true, "username": "demo-user" })
    ));
}

#[test]
fn nothing_to_restore_or_failed_restore_is_settled() {
    assert!(restore_settled(
        &json!({ "logged_in": false, "restore": "none" })
    ));
    assert!(restore_settled(
        &json!({ "logged_in": false, "restore": "failed" })
    ));
}

/// Me 没有账号登录（`account_login` 为 false）：不等登录恢复。
#[cfg(feature = "me")]
#[test]
fn no_account_login_never_waits() {
    assert!(restore_settled(
        &json!({ "logged_in": false, "restore": "pending" })
    ));
}

#[cfg(not(feature = "me"))]
#[test]
fn pending_or_old_host_keeps_waiting() {
    assert!(!restore_settled(
        &json!({ "logged_in": false, "restore": "pending" })
    ));
    // 老宿主没有 `restore`：照旧等到上限。
    assert!(!restore_settled(&json!({ "logged_in": false })));
    // 不认识的取值按「可能还在恢复」算。
    assert!(!restore_settled(
        &json!({ "logged_in": false, "restore": "later" })
    ));
    assert!(!restore_settled(
        &json!({ "logged_in": false, "restore": 1 })
    ));
}
