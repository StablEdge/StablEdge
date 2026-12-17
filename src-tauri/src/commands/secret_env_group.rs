//! 密钥变量命名分组的前端命令（设置页用，Q-84）：改名、移动、解散。
//!
//! 只改组表，不碰变量值；都返回最新列表（条目的 `group` / `groupId` 即分组）。录入时入组见
//! [`super::secret_env::secret_env_set`] 的 `group` 参数。错误码见 `security::secret_env::codes`。
//! 核心在 [`super::secret_env_group_core`]（终端桥也调它）。

use super::secret_env_group_core as core;
use crate::commands::error::CommandResult;
use crate::security::secret_env::SecretEnvEntry;
use crate::state::{AccountScopeToken, AppState};
use tauri::State;

/// 组改名；新名与另一个组重名（不区分大小写）时返回 `SECRET_ENV_GROUP_NAME_TAKEN`。
#[tauri::command]
#[specta::specta]
pub async fn secret_env_group_rename(
    state: State<'_, AppState>,
    group_id: String,
    name: String,
    scope_token: AccountScopeToken,
) -> CommandResult<Vec<SecretEnvEntry>> {
    core::rename(&state, &scope_token, &group_id, &name).await
}

/// 把变量移入组 `group`（按名字找，不存在就新建），`None` 移到未分组。
/// 目标组放不下时整批不动，返回 `SECRET_ENV_GROUP_FULL`。
#[tauri::command]
#[specta::specta]
pub async fn secret_env_group_move(
    state: State<'_, AppState>,
    names: Vec<String>,
    group: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<Vec<SecretEnvEntry>> {
    core::move_to(&state, &scope_token, &names, group.as_deref()).await
}

/// 解散组：成员回到未分组，变量值与元数据都保留。
#[tauri::command]
#[specta::specta]
pub async fn secret_env_group_dissolve(
    state: State<'_, AppState>,
    group_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<Vec<SecretEnvEntry>> {
    core::dissolve(&state, &scope_token, &group_id).await
}
