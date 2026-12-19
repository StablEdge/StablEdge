//! 退出登录时会话删不掉（Linux 上钥匙串锁着或不应答）的记账路径。
//!
//! 记账开关单独成参数（`clear_session_with_policy`），所以这些用例在所有平台都跑。

use super::pending_delete::PENDING_DELETES_FILE_NAME;
use super::session::{session_locator, ClearOutcome};
use super::{ApiKeyStore, AuthSession};
use crate::security::error::{KeyringLockedReason, SecurityError};
use crate::state::AccountScopeSnapshot;
use std::path::Path;

const PRINCIPAL: &str = "p2_00000000000000000000000000000001";
const USER_KEY: &str = "0123456789abcdef";

fn scope(root: &Path) -> AccountScopeSnapshot {
    AccountScopeSnapshot {
        auth_tenant_id: "tenant-a".to_owned(),
        tenant_id: "tenant-a".to_owned(),
        principal_key: PRINCIPAL.to_owned(),
        storage_tenant_key: "tenant-a".to_owned(),
        storage_user_key: USER_KEY.to_owned(),
        hash_version: crate::security::principal::PRINCIPAL_HASH_VERSION_V1,
        user_id: "compat".to_owned(),
        user_hash: USER_KEY.to_owned(),
        user_root: root.to_path_buf(),
    }
}

fn session(token: &str) -> AuthSession {
    AuthSession {
        access_token: token.to_owned(),
        refresh_token: None,
        username: None,
        refresh_expires_at: None,
        must_change_password: false,
        saved_at: 1.0,
    }
}

fn locked() -> SecurityError {
    SecurityError::KeyringLocked(KeyringLockedReason::CallTimedOut)
}

fn store_with_ledger(root: &Path) -> ApiKeyStore {
    ApiKeyStore::in_memory().with_pending_delete_ledger(root.join(PENDING_DELETES_FILE_NAME))
}

#[test]
fn locked_logout_is_deferred_and_the_session_never_comes_back() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path());
    let store = store_with_ledger(dir.path());
    store.store_v2_auth_session(&scope, &session("AT")).unwrap();
    let v2_key = session_locator(&scope).unwrap().keyring_key().unwrap();
    assert!(store.has_raw_entry(&v2_key));

    store.set_memory_refusal(Some(locked));
    let outcome = store.clear_session_with_policy(&scope, true).unwrap();
    assert_eq!(outcome, ClearOutcome::Deferred);
    // 钥匙串还锁着：读会话不去碰钥匙串，直接当作已退出。
    assert!(store.load_v2_auth_session(&scope).unwrap().is_none());

    // 「重启」：新实例读同一本账，钥匙串解开后补删。
    let restarted = store_with_ledger(dir.path());
    store.set_memory_refusal(None);
    assert!(restarted.is_delete_pending(&v2_key));
    drop(restarted);
    assert!(store.load_v2_auth_session(&scope).unwrap().is_none());
    assert!(!store.has_raw_entry(&v2_key), "pending delete is purged once usable");
    assert!(!store.has_pending_deletes());
}

#[test]
fn logging_in_again_after_a_deferred_logout_keeps_the_new_session() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path());
    let store = store_with_ledger(dir.path());
    store.store_v2_auth_session(&scope, &session("old")).unwrap();
    store.set_memory_refusal(Some(locked));
    store.clear_session_with_policy(&scope, true).unwrap();
    store.set_memory_refusal(None);

    store.store_v2_auth_session(&scope, &session("new")).unwrap();
    let loaded = store.load_v2_auth_session(&scope).unwrap().expect("new session");
    assert_eq!(loaded.access_token, "new");
    assert!(!store.has_pending_deletes());
}

#[test]
fn without_the_linux_policy_a_failed_delete_still_errors() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path());
    let store = store_with_ledger(dir.path());
    store.store_v2_auth_session(&scope, &session("AT")).unwrap();
    store.set_memory_refusal(Some(locked));
    let error = store.clear_session_with_policy(&scope, false).unwrap_err();
    assert_eq!(error.keyring_reason(), Some("call_timed_out"));
    assert!(!store.has_pending_deletes());
}

#[test]
fn without_a_ledger_a_failed_delete_still_errors() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path());
    let store = ApiKeyStore::in_memory();
    store.set_memory_refusal(Some(locked));
    assert!(store.clear_session_with_policy(&scope, true).is_err());
}

#[test]
fn usable_keyring_deletes_immediately() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path());
    let store = store_with_ledger(dir.path());
    store.store_v2_auth_session(&scope, &session("AT")).unwrap();
    let outcome = store.clear_session_with_policy(&scope, true).unwrap();
    assert_eq!(outcome, ClearOutcome::Deleted);
    assert!(store.load_v2_auth_session(&scope).unwrap().is_none());
}
