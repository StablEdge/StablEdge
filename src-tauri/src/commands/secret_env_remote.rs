//! 密钥环境变量用于 SSH 远端命令的前端命令（0.4.5 §二十三）：主机授权、白名单、撤销。
//!
//! 授权只在这里写：agent 命中 `SECRET_ENV_REMOTE_HOST_NOT_GRANTED` 后由对话卡片在用户确认后调用，
//! 设置页改白名单 / 撤销同样走这里。网关只读授权记录，sidecar 无法自行授权。
//! 连接目标一律由宿主按 profile 现算（[`remote::target_of`]），不信任前端传入的主机名。

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::scope_guard::account_write_guard;
use crate::remote::profile::get_profile;
use crate::security::error::SecurityError;
use crate::security::secret_env::remote::{self, hosts, RemoteHostGrant};
use crate::state::{AccountScopeToken, AppState};
#[cfg(feature = "gui")]
use tauri::State;

const SECRET_ENV_REMOTE_FAILED: &str = "SECRET_ENV_REMOTE_FAILED";

fn map_error(error: SecurityError) -> SerializableError {
    match error {
        SecurityError::Validation(message) => SerializableError::validation(message),
        other => SerializableError::new(SECRET_ENV_REMOTE_FAILED, other.to_string()),
    }
}

/// 已授权的主机（含白名单），按 profile id 排序。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub fn secret_env_remote_hosts_list(
    state: State<'_, AppState>,
) -> CommandResult<Vec<RemoteHostGrant>> {
    hosts::read(&state.user_root()).map_err(map_error)
}

/// 用户在对话卡片上确认：授权把 `names` 送往该 SSH 主机（并入白名单）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn secret_env_remote_grant(
    state: State<'_, AppState>,
    profile_id: String,
    names: Vec<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<RemoteHostGrant> {
    grant_host(&state, &profile_id, &names, &scope_token).await
}

/// `secret_env_remote_grant` 的授权记录；桌面与手机卡片共用（主机由宿主按 profile 现算）。
pub(crate) async fn grant_host(
    state: &AppState,
    profile_id: &str,
    names: &[String],
    scope_token: &AccountScopeToken,
) -> CommandResult<RemoteHostGrant> {
    const OP: &str = "secret_env_remote_grant";
    let _scope_guard = account_write_guard(state, scope_token, OP).await?;
    let user_root = state.user_root();
    let record = get_profile(&user_root, profile_id)
        .map_err(crate::remote::RemoteError::into_serializable)?;
    let target = remote::target_of(&record);
    hosts::grant(&user_root, profile_id, &target, names).map_err(map_error)
}

/// 设置页整体替换某台主机的白名单；主机须已授权过。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn secret_env_remote_set_allowed(
    state: State<'_, AppState>,
    profile_id: String,
    names: Vec<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<RemoteHostGrant> {
    const OP: &str = "secret_env_remote_set_allowed";
    let _scope_guard = account_write_guard(&state, &scope_token, OP).await?;
    hosts::set_allowed(&state.user_root(), &profile_id, &names).map_err(map_error)
}

/// 撤销主机授权（连同白名单）；返回是否真的删除了记录。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn secret_env_remote_revoke(
    state: State<'_, AppState>,
    profile_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<bool> {
    const OP: &str = "secret_env_remote_revoke";
    let _scope_guard = account_write_guard(&state, &scope_token, OP).await?;
    hosts::revoke(&state.user_root(), &profile_id).map_err(map_error)
}
