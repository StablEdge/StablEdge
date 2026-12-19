//! 用户点「登录」时让系统钥匙串准备好（只有 Linux 真做事）。
//!
//! 后台路径（启动、恢复会话、存取凭据）碰到锁着的钥匙串只报错、不弹框；只有这里，在用户
//! 亲手点了登录之后，才请钥匙串服务弹一次解锁框，最多等 [`UNLOCK_PROMPT_TIMEOUT_SECS`]。
//! 没有钥匙串服务、没有默认钥匙串时不弹框，直接报错，前端据此拦下登录。
//! 解开以后顺手补删退出时没删掉的会话（见 `pending_delete`）。

use std::sync::atomic::{AtomicBool, Ordering};

use super::ApiKeyStore;
use crate::security::error::{KeyringLockedReason, SecurityError};

/// 解锁框最多等这么久；命令层的总时限比它略长（见 `commands::auth`）。
pub(crate) const UNLOCK_PROMPT_TIMEOUT_SECS: u64 = 120;

/// 同一时间只弹一个解锁框；第二次点登录直接报「没解开」，不叠框。
static PREPARE_IN_FLIGHT: AtomicBool = AtomicBool::new(false);

struct InFlight;

impl InFlight {
    fn acquire() -> Result<Self, SecurityError> {
        if PREPARE_IN_FLIGHT.swap(true, Ordering::SeqCst) {
            return Err(unlock_not_completed());
        }
        Ok(Self)
    }
}

impl Drop for InFlight {
    fn drop(&mut self) {
        PREPARE_IN_FLIGHT.store(false, Ordering::SeqCst);
    }
}

fn unlock_not_completed() -> SecurityError {
    SecurityError::KeyringLocked(KeyringLockedReason::UnlockNotCompleted)
}

fn is_plain_locked(error: &SecurityError) -> bool {
    matches!(error, SecurityError::KeyringLocked(KeyringLockedReason::Locked))
}

/// 登录前调用：钥匙串可用就放行；锁着就请用户解锁；其余情况报错。
pub(crate) fn prepare_for_login(keyring: &ApiKeyStore) -> Result<(), SecurityError> {
    let _in_flight = InFlight::acquire()?;
    make_usable(keyring, unlock_default_keyring)?;
    keyring.purge_pending_deletes();
    Ok(())
}

fn make_usable(
    keyring: &ApiKeyStore,
    unlock: impl FnOnce() -> Result<(), SecurityError>,
) -> Result<(), SecurityError> {
    let error = match keyring.ensure_system_usable() {
        Ok(()) => return Ok(()),
        Err(error) => error,
    };
    if !is_plain_locked(&error) {
        return Err(error);
    }
    unlock()?;
    match keyring.ensure_system_usable() {
        Err(still) if is_plain_locked(&still) => Err(unlock_not_completed()),
        other => other,
    }
}

/// 请钥匙串服务弹解锁框并等结果。取消、超时都算没解开。
#[cfg(target_os = "linux")]
fn unlock_default_keyring() -> Result<(), SecurityError> {
    use crate::security::error::KeyringUnavailableReason as Missing;
    use dbus_secret_service::{EncryptionType, SecretService};

    let missing = |reason: Missing| {
        move |error: dbus_secret_service::Error| {
            SecurityError::KeyringUnavailable(reason, error.to_string())
        }
    };
    let timeout = UNLOCK_PROMPT_TIMEOUT_SECS;
    let service = SecretService::connect_with_max_prompt_timeout(EncryptionType::Plain, timeout)
        .map_err(missing(Missing::NoService))?;
    let collection = service
        .get_default_collection()
        .map_err(missing(Missing::NoDefaultKeyring))?;
    collection.ensure_unlocked().map_err(|error| {
        tracing::info!(error = %error, "keyring unlock prompt did not complete");
        unlock_not_completed()
    })
}

/// 其余平台的钥匙串不会报「锁着」，走不到这里。
#[cfg(not(target_os = "linux"))]
fn unlock_default_keyring() -> Result<(), SecurityError> {
    Err(unlock_not_completed())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::error::KeyringUnavailableReason;

    fn locked() -> SecurityError {
        SecurityError::KeyringLocked(KeyringLockedReason::Locked)
    }

    fn missing() -> SecurityError {
        SecurityError::KeyringUnavailable(KeyringUnavailableReason::NoService, "none".into())
    }

    #[test]
    fn usable_keyring_never_prompts() {
        let store = ApiKeyStore::in_memory();
        let outcome = make_usable(&store, || panic!("must not prompt"));
        assert!(outcome.is_ok());
    }

    #[test]
    fn missing_keyring_fails_without_prompting() {
        let store = ApiKeyStore::in_memory_refusing(missing);
        let error = make_usable(&store, || panic!("must not prompt")).unwrap_err();
        assert_eq!(error.keyring_reason(), Some("no_service"));
    }

    #[test]
    fn locked_keyring_prompts_once_and_passes_after_unlock() {
        let store = ApiKeyStore::in_memory_refusing(locked);
        let outcome = make_usable(&store, || {
            store.set_memory_refusal(None);
            Ok(())
        });
        assert!(outcome.is_ok());
    }

    #[test]
    fn cancelled_or_ineffective_unlock_reports_unlock_not_completed() {
        let store = ApiKeyStore::in_memory_refusing(locked);
        let cancelled = make_usable(&store, || Err(unlock_not_completed())).unwrap_err();
        assert_eq!(cancelled.keyring_reason(), Some("unlock_not_completed"));
        let still_locked = make_usable(&store, || Ok(())).unwrap_err();
        assert_eq!(still_locked.keyring_reason(), Some("unlock_not_completed"));
    }

    #[test]
    fn second_prepare_while_one_is_in_flight_is_refused() {
        let held = InFlight::acquire().expect("first acquire");
        let error = InFlight::acquire().err().expect("second acquire refused");
        assert_eq!(error.keyring_reason(), Some("unlock_not_completed"));
        drop(held);
        assert!(InFlight::acquire().is_ok());
    }
}
