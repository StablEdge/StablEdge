//! 密钥变量命名分组的宿主核心（Q-84）：改名、移动、解散。图形版命令
//! （[`super::secret_env_group`]，只在 GUI 宿主编译）和终端桥（`tui_bridge::manage::sync`）共用。
//!
//! 只改组表，不碰变量值；都在账号写锁下执行并返回最新列表（条目不带值）。
//! 错误码见 `security::secret_env::codes`。

use super::secret_env::{list_all, with_store};
use crate::commands::error::CommandResult;
use crate::commands::scope_guard::account_write_guard;
use crate::security::secret_env::SecretEnvEntry;
use crate::state::{AccountScopeToken, AppState};

/// 账号写锁里记的操作名（沿用图形版命令名）。
mod ops {
    pub const RENAME: &str = "secret_env_group_rename";
    pub const MOVE: &str = "secret_env_group_move";
    pub const DISSOLVE: &str = "secret_env_group_dissolve";
}

/// 当前全部变量（含分组；不带值）。
pub fn list(state: &AppState) -> CommandResult<Vec<SecretEnvEntry>> {
    list_all(state)
}

/// 组改名；新名与另一个组重名（不区分大小写）时返回 `SECRET_ENV_GROUP_NAME_TAKEN`。
pub async fn rename(
    state: &AppState,
    token: &AccountScopeToken,
    group_id: &str,
    name: &str,
) -> CommandResult<Vec<SecretEnvEntry>> {
    let _scope_guard = account_write_guard(state, token, ops::RENAME).await?;
    with_store(state, |store| store.rename_group(group_id, name))?;
    list_all(state)
}

/// 把变量移入组 `group`（按名字找，不存在就新建），`None` 或空白名移到未分组。
/// 目标组放不下时整批不动，返回 `SECRET_ENV_GROUP_FULL`。
pub async fn move_to(
    state: &AppState,
    token: &AccountScopeToken,
    names: &[String],
    group: Option<&str>,
) -> CommandResult<Vec<SecretEnvEntry>> {
    let _scope_guard = account_write_guard(state, token, ops::MOVE).await?;
    let group = group.filter(|name| !name.trim().is_empty());
    with_store(state, |store| store.move_to_group(names, group))?;
    list_all(state)
}

/// 把变量移进 id 为 `group_id` 的已有组（查组与移动同锁同事务）；组不存在回
/// `SECRET_ENV_GROUP_NOT_FOUND`，放不下回 `SECRET_ENV_GROUP_FULL`，都整批不动。
pub async fn move_to_group_id(
    state: &AppState,
    token: &AccountScopeToken,
    names: &[String],
    group_id: &str,
) -> CommandResult<Vec<SecretEnvEntry>> {
    let _scope_guard = account_write_guard(state, token, ops::MOVE).await?;
    with_store(state, |store| store.move_to_group_id(names, group_id))?;
    list_all(state)
}

/// 解散组：成员回到未分组，变量值与元数据都保留。
pub async fn dissolve(
    state: &AppState,
    token: &AccountScopeToken,
    group_id: &str,
) -> CommandResult<Vec<SecretEnvEntry>> {
    let _scope_guard = account_write_guard(state, token, ops::DISSOLVE).await?;
    with_store(state, |store| store.dissolve_group(group_id))?;
    list_all(state)
}
