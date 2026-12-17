//! 角色编辑器「经验」「资料」页签。经验只看与删，由成员在验收通过的任务里经网关写入；
//! 资料在这里上传与删除，上传后请 sidecar 解析一遍，好在列表里标出读不出文字的文件。
//! 主体在 [`crate::team_core::knowledge`]（终端桥共用）。

use crate::commands::error::CommandResult;
use crate::commands::scope_guard::account_write_guard;
use crate::state::{AccountScopeToken, AppState};
use crate::team::role_knowledge::KnowledgeListing;
use crate::team_core::knowledge;
use tauri::State;

pub use crate::team_core::knowledge::RoleExperienceList;

#[tauri::command]
#[specta::specta]
pub async fn team_role_experience_list(
    state: State<'_, AppState>,
    role_id: String,
) -> CommandResult<RoleExperienceList> {
    knowledge::experience_list(&state, role_id).await
}

#[tauri::command]
#[specta::specta]
pub async fn team_role_experience_delete(
    state: State<'_, AppState>,
    role_id: String,
    experience_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _guard = account_write_guard(&state, &scope_token, "team_role_experience_delete").await?;
    knowledge::experience_delete(&state, role_id, experience_id).await
}

#[tauri::command]
#[specta::specta]
pub async fn team_role_knowledge_list(
    state: State<'_, AppState>,
    role_id: String,
) -> CommandResult<KnowledgeListing> {
    knowledge::knowledge_list(&state, role_id).await
}

/// 复制用户选的文件进角色的资料文件夹（同名覆盖），返回更新后的列表。
#[tauri::command]
#[specta::specta]
pub async fn team_role_knowledge_import(
    state: State<'_, AppState>,
    role_id: String,
    paths: Vec<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<KnowledgeListing> {
    let guard = account_write_guard(&state, &scope_token, "team_role_knowledge_import").await?;
    knowledge::import_files(&state, guard, role_id, paths).await
}

#[tauri::command]
#[specta::specta]
pub async fn team_role_knowledge_delete(
    state: State<'_, AppState>,
    role_id: String,
    name: String,
    scope_token: AccountScopeToken,
) -> CommandResult<KnowledgeListing> {
    let _guard = account_write_guard(&state, &scope_token, "team_role_knowledge_delete").await?;
    knowledge::knowledge_delete(&state, role_id, name).await
}
