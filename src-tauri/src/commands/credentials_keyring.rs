//! 登录会话进系统钥匙串的通用件：在后台线程上跑钥匙串调用、失败怎么报给前端、钥匙串相关的错误码，
//! 以及登录前准备钥匙串的命令 `auth_keyring_prepare`。
//!
//! 登录会话槽位（`commands::auth`）和凭据移交（`credentials::install`）共用这些；放在凭据域而不是
//! `commands::auth`，是因为 StablEdge Me 导出时整块剥掉账号登录，这几样凭据移交还要用。
//!
//! 钥匙串调用是同步的（Linux 上是 D-Bus），不能占着异步运行时的线程；这里统一挪到
//! `spawn_blocking` 上跑。单次调用的时限由 `security::keyring` 的执行器保证。

use std::time::Duration;

use crate::commands::error::{SerializableError, SerializableErrorDetails};
use crate::security::error::{KeyringLockedReason, SecurityError};

/// 钥匙串存取的 `SerializableError.code`，与前端 `src/platform/authErrorCodes.ts` 的 `AUTH_ERROR` 一一对齐。
/// `SESSION_OP_FAILED` 的字面量只在两种形态共用的 `app_identity::codes` 定义，这里转出。
pub(crate) mod codes {
    pub use crate::commands::app_identity::codes::SESSION_OP_FAILED;
    /// Linux：系统钥匙串没有存处——没有钥匙串服务、没有默认钥匙串，或者会话写进去读不回来。
    /// `details.key` 是 `no_service` / `no_default_keyring` / `not_persisted`。
    pub const KEYRING_UNAVAILABLE: &str = "AUTH_KEYRING_UNAVAILABLE";
    /// Linux：默认钥匙串锁着、解锁没完成，或者钥匙串调用超时。
    /// `details.key` 是 `locked` / `unlock_not_completed` / `call_timed_out`。
    pub const KEYRING_LOCKED: &str = "AUTH_KEYRING_LOCKED";
}

/// 钥匙串操作失败对应的错误。没有存处、锁着各有一个码，`details.key` 说是哪一种原因，
/// 前端据此提示该装、该建还是该解锁；其余失败仍是 [`codes::SESSION_OP_FAILED`]。
pub(crate) fn session_err(op: &str, e: SecurityError) -> SerializableError {
    let message = format!("{op}: {e}");
    let code = match &e {
        SecurityError::KeyringUnavailable(..) => codes::KEYRING_UNAVAILABLE,
        SecurityError::KeyringLocked(_) => codes::KEYRING_LOCKED,
        _ => return SerializableError::new(codes::SESSION_OP_FAILED, message),
    };
    let details = SerializableErrorDetails {
        key: e.keyring_reason().map(str::to_owned),
        ..Default::default()
    };
    SerializableError::new(code, message).with_details(details)
}

/// 在阻塞线程池上跑一件钥匙串的事。`deadline` 给了就最多等这么久，过了按「解锁没完成」报
/// （那件事本身会在后台跑完，不会被打断）。
pub(crate) async fn run_keyring_job<T, F>(
    op: &'static str,
    deadline: Option<Duration>,
    job: F,
) -> Result<T, SerializableError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, SecurityError> + Send + 'static,
{
    let task = tokio::task::spawn_blocking(job);
    let joined = match deadline {
        Some(limit) => match tokio::time::timeout(limit, task).await {
            Ok(joined) => joined,
            Err(_) => {
                let late = SecurityError::KeyringLocked(KeyringLockedReason::UnlockNotCompleted);
                return Err(session_err(op, late));
            }
        },
        None => task.await,
    };
    let outcome = joined.map_err(|error| {
        SerializableError::new(codes::SESSION_OP_FAILED, format!("{op}: {error}"))
    })?;
    outcome.map_err(|e| session_err(op, e))
}

/// 登录前准备钥匙串的总时限：解锁框的等待上限再留一点余量给探测和补删。
#[cfg(feature = "gui")]
const KEYRING_PREPARE_DEADLINE: Duration =
    Duration::from_secs(crate::security::keyring::UNLOCK_PROMPT_TIMEOUT_SECS + 10);

/// 用户点「登录」之后、发账号密码之前调：确认系统钥匙串存得了会话。Linux 上锁着就请系统
/// 弹一次解锁框，最多等 [`KEYRING_PREPARE_DEADLINE`]；没有钥匙串服务或默认钥匙串时直接
/// 报错。只在用户操作时调，启动和后台恢复不调。Windows、macOS 直接放行。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn auth_keyring_prepare(
    state: tauri::State<'_, crate::state::AppState>,
) -> crate::commands::error::CommandResult<()> {
    let keyring = state.keyring.clone();
    run_keyring_job(
        "auth_keyring_prepare",
        Some(KEYRING_PREPARE_DEADLINE),
        move || crate::security::keyring::prepare_for_login(&keyring),
    )
    .await
}

#[cfg(test)]
#[path = "credentials_keyring_tests.rs"]
mod tests;
