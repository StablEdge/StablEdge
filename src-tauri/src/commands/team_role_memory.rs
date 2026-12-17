//! 角色编辑器「记忆」页签：看与删角色自己记下的记忆。记忆只由角色在工作中经网关写入，
//! 这里不提供新增与修改。主体在 [`crate::team_core::knowledge`]（终端桥共用）。

use crate::commands::error::CommandResult;
use crate::commands::scope_guard::account_write_guard;
use crate::state::{AccountScopeToken, AppState};
use crate::team_core::knowledge;
use tauri::State;

pub use crate::team_core::knowledge::RoleMemoryList;

/// 某个角色的全部记忆。
#[tauri::command]
#[specta::specta]
pub async fn team_role_memory_list(
    state: State<'_, AppState>,
    role_id: String,
) -> CommandResult<RoleMemoryList> {
    knowledge::memory_list(&state, role_id).await
}

/// 删掉角色的一条记忆。
#[tauri::command]
#[specta::specta]
pub async fn team_role_memory_delete(
    state: State<'_, AppState>,
    role_id: String,
    memory_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _guard = account_write_guard(&state, &scope_token, "team_role_memory_delete").await?;
    knowledge::memory_delete(&state, role_id, memory_id).await
}
