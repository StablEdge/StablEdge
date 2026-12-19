//! `credentials_keyring.rs` 的单测（原在 `commands/auth/session_error.rs`）。

use super::*;
use crate::security::error::KeyringUnavailableReason as Missing;
use crate::security::ApiKeyStore;

const OP: &str = "auth_save_session";

#[test]
fn keyring_state_gets_its_own_code_and_other_failures_keep_the_old_one() {
    let missing = |reason| SecurityError::KeyringUnavailable(reason, "x".into());
    let locked = SecurityError::KeyringLocked;
    let cases = [
        (
            missing(Missing::NoService),
            codes::KEYRING_UNAVAILABLE,
            Some("no_service"),
        ),
        (
            missing(Missing::NoDefaultKeyring),
            codes::KEYRING_UNAVAILABLE,
            Some("no_default_keyring"),
        ),
        (
            missing(Missing::NotPersisted),
            codes::KEYRING_UNAVAILABLE,
            Some("not_persisted"),
        ),
        (
            locked(KeyringLockedReason::Locked),
            codes::KEYRING_LOCKED,
            Some("locked"),
        ),
        (
            locked(KeyringLockedReason::UnlockNotCompleted),
            codes::KEYRING_LOCKED,
            Some("unlock_not_completed"),
        ),
        (
            locked(KeyringLockedReason::CallTimedOut),
            codes::KEYRING_LOCKED,
            Some("call_timed_out"),
        ),
        (
            SecurityError::Keyring("x".into()),
            codes::SESSION_OP_FAILED,
            None,
        ),
        (
            SecurityError::Validation("x".into()),
            codes::SESSION_OP_FAILED,
            None,
        ),
    ];
    for (error, expected_code, expected_reason) in cases {
        let detail = error.to_string();
        let mapped = session_err(OP, error);
        assert_eq!(mapped.code, expected_code);
        assert!(mapped.message.starts_with(OP) && mapped.message.ends_with(&detail));
        assert!(!mapped.retryable);
        let reason = mapped.details.and_then(|details| details.key);
        assert_eq!(reason.as_deref(), expected_reason);
    }
}

/// 单测用的内存钥匙串不碰系统钥匙串；注入拒绝后可用性检查按拒绝的原因报。
#[tokio::test]
async fn storable_check_follows_the_keyring_state() {
    let usable = std::sync::Arc::new(ApiKeyStore::in_memory());
    assert!(
        run_keyring_job(OP, None, move || usable.ensure_system_usable())
            .await
            .is_ok()
    );
    let refusing = std::sync::Arc::new(ApiKeyStore::in_memory_refusing(|| {
        SecurityError::KeyringLocked(KeyringLockedReason::Locked)
    }));
    let error = run_keyring_job(OP, None, move || refusing.ensure_system_usable())
        .await
        .unwrap_err();
    assert_eq!(error.code, codes::KEYRING_LOCKED);
}

#[tokio::test]
async fn keyring_job_past_its_deadline_reports_unlock_not_completed() {
    let error = run_keyring_job(OP, Some(Duration::from_millis(20)), || {
        std::thread::sleep(Duration::from_millis(300));
        Ok(())
    })
    .await
    .unwrap_err();
    assert_eq!(error.code, codes::KEYRING_LOCKED);
    let reason = error.details.and_then(|details| details.key);
    assert_eq!(reason.as_deref(), Some("unlock_not_completed"));
}

#[tokio::test]
async fn keyring_job_errors_are_mapped() {
    let error = run_keyring_job::<(), _>(OP, None, || Err(SecurityError::Keyring("x".into())))
        .await
        .unwrap_err();
    assert_eq!(error.code, codes::SESSION_OP_FAILED);
}
