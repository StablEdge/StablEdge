//! `auth.status` 的 `credential_store` 字段：宿主的凭据存在系统凭据库还是本地文件。
//!
//! 加法字段，老客户端忽略。系统凭据库为 `{"kind":"system"}`；宿主改存文件时（Windows：SSH 密钥
//! 登录这类没有凭据集的会话）为 `{"kind":"file","path":"<凭据目录>"}`，客户端据此提示用户凭据所在。
//! 已登录、但这次登录的会话没能写进凭据文件时再带 `"session_saved": false` 和
//! `"save_error"`（`insecure` / `no_space` / `not_writable` / `write_failed`，见
//! `security::keyring::unsaved_session`）：本次登录可用，宿主退出后要重新登录。
//! 与 Linux 线（C1 `5de476d55`）同名同形。

use serde_json::{json, Value};

use crate::security::keyring::{credential_backend, unsaved_session, CredentialBackend};

const KIND_SYSTEM: &str = "system";
const KIND_FILE: &str = "file";
/// `diag.last_exit` / `settings.safety` 的 `system_store`：系统凭据库现在能不能用。
pub(super) const SYSTEM_STORE_AVAILABLE: &str = "available";
pub(super) const SYSTEM_STORE_UNAVAILABLE: &str = "unavailable";

/// 本宿主进程的取值。存放处启动时定下、之后不变；没存下的状态只在已登录时带。
pub(super) fn current(logged_in: bool) -> Value {
    let unsaved = logged_in.then(unsaved_session::reason).flatten();
    with_save_state(shape(&credential_backend()), unsaved)
}

pub(super) fn shape(backend: &CredentialBackend) -> Value {
    match backend {
        CredentialBackend::System => json!({ "kind": KIND_SYSTEM }),
        CredentialBackend::File { path } => json!({
            "kind": KIND_FILE,
            "path": path.display().to_string(),
        }),
    }
}

/// 系统凭据库现在能不能用（只读，不另做探测、不按平台分支）：复用启动时定下的存放处——改存文件
/// 就是系统凭据库不可用，用着系统凭据库就是可用。运行期探测以后接在这里。
pub(super) fn system_store(backend: &CredentialBackend) -> &'static str {
    match backend {
        CredentialBackend::File { .. } => SYSTEM_STORE_UNAVAILABLE,
        CredentialBackend::System => SYSTEM_STORE_AVAILABLE,
    }
}

/// 会话没存下时补上 `session_saved: false` 与原因码；存下了不加字段。
pub(super) fn with_save_state(mut value: Value, unsaved: Option<&str>) -> Value {
    if let Some(reason) = unsaved {
        value["session_saved"] = Value::Bool(false);
        value["save_error"] = Value::from(reason);
    }
    value
}

#[cfg(test)]
#[path = "credential_store_tests.rs"]
mod tests;
