//! Agent Team 角色库、团队定义与办公室对话绑定的宿主命令，数据在每用户的 `team.db`
//! （见 [`crate::team`]）。

use crate::commands::error::{CommandResult, SerializableError};
#[cfg(feature = "gui")]
use crate::commands::scope_guard::account_write_guard;
#[cfg(feature = "gui")]
use crate::state::{AccountScopeToken, AppState};
use crate::team::codes::{TeamError, TEAM_STORE_FAILED};
#[cfg(feature = "gui")]
use crate::team::model::{
    TeamConversationInfo, TeamConversationRecord, TeamInput, TeamPolicy, TeamRecord,
    TeamRoleDeleteOutcome, TeamRoleInput, TeamRoleRecord,
};
use crate::team::runtime::{self, TeamTurnContext};
use crate::team::store;
#[cfg(feature = "gui")]
use crate::team::{conversations, policy, roles, teams};
use rusqlite::Connection;
use std::path::PathBuf;
#[cfg(feature = "gui")]
use tauri::State;

/// 在阻塞线程池里打开 `team.db` 并执行 `f`。打不开库可重试，校验失败按错误码原样回给前端。
pub(crate) async fn with_store<T, F>(user_root: PathBuf, f: F) -> CommandResult<T>
where
    T: Send + 'static,
    F: FnOnce(&mut Connection) -> Result<T, TeamError> + Send + 'static,
{
    tokio::task::spawn_blocking(move || {
        let mut conn = store::open(&user_root)
            .map_err(|message| SerializableError::retryable(TEAM_STORE_FAILED, message))?;
        f(&mut conn).map_err(|error| SerializableError::new(error.code, error.message))
    })
    .await
    .map_err(|error| SerializableError::retryable(TEAM_STORE_FAILED, error.to_string()))?
}

/// 团队人数上限、字数上限与各能力档位允许的工具。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn team_policy_get() -> CommandResult<TeamPolicy> {
    Ok(policy::team_policy())
}

/// 角色库，按创建先后排。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn team_role_list(state: State<'_, AppState>) -> CommandResult<Vec<TeamRoleRecord>> {
    with_store(state.user_root(), |conn| Ok(roles::list_roles(conn)?)).await
}

/// 新建（`id` 为空）或修改角色，返回存好的角色。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn team_role_save(
    state: State<'_, AppState>,
    role: TeamRoleInput,
    scope_token: AccountScopeToken,
) -> CommandResult<TeamRoleRecord> {
    let _guard = account_write_guard(&state, &scope_token, "team_role_save").await?;
    with_store(state.user_root(), move |conn| {
        roles::save_role(conn, role, store::now_ms())
    })
    .await
}

/// 删除角色；还有团队在用时不删，带回这些团队名。删掉后连同他的私有资料一起清掉。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn team_role_delete(
    state: State<'_, AppState>,
    id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<TeamRoleDeleteOutcome> {
    let _guard = account_write_guard(&state, &scope_token, "team_role_delete").await?;
    crate::team_core::knowledge::delete_role(&state, id).await
}

/// 所有团队，按创建先后排。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn team_list(state: State<'_, AppState>) -> CommandResult<Vec<TeamRecord>> {
    with_store(state.user_root(), |conn| Ok(teams::list_teams(conn)?)).await
}

/// 新建（`id` 为空）或修改团队，返回存好的团队。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn team_save(
    state: State<'_, AppState>,
    team: TeamInput,
    scope_token: AccountScopeToken,
) -> CommandResult<TeamRecord> {
    let _guard = account_write_guard(&state, &scope_token, "team_save").await?;
    with_store(state.user_root(), move |conn| {
        teams::save_team(conn, team, store::now_ms())
    })
    .await
}

/// 删除团队，返回是否真的删了。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn team_delete(
    state: State<'_, AppState>,
    id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<bool> {
    let _guard = account_write_guard(&state, &scope_token, "team_delete").await?;
    with_store(state.user_root(), move |conn| teams::delete_team(conn, &id)).await
}

/// 认领给新库补预设团队；返回 `true` 时前端把预设角色与团队写进来，整个库只会有一次。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn team_preset_seed_claim(
    state: State<'_, AppState>,
    scope_token: AccountScopeToken,
) -> CommandResult<bool> {
    let _guard = account_write_guard(&state, &scope_token, "team_preset_seed_claim").await?;
    with_store(state.user_root(), |conn| {
        Ok(store::claim_preset_seed(conn)?)
    })
    .await
}

/// 所有办公室对话，新对话最先；对应 thread 已不在的绑定不列出。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn team_conversation_list(
    state: State<'_, AppState>,
) -> CommandResult<Vec<TeamConversationInfo>> {
    crate::team_core::offices::conversation_list(&state).await
}

/// 把一条（隐藏的）对话绑到团队上，之后这条对话的每一轮都按团队运行。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn team_conversation_bind(
    state: State<'_, AppState>,
    thread_id: String,
    team_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<TeamConversationRecord> {
    let _guard = account_write_guard(&state, &scope_token, "team_conversation_bind").await?;
    with_store(state.user_root(), move |conn| {
        conversations::bind_conversation(conn, &thread_id, &team_id, store::now_ms())
    })
    .await
}

/// 删除办公室对话后解除绑定；对话由 `thread_delete` 删，成员线程不连带（Q-286-6）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn team_conversation_unbind(
    state: State<'_, AppState>,
    thread_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<bool> {
    let _guard = account_write_guard(&state, &scope_token, "team_conversation_unbind").await?;
    with_store(state.user_root(), move |conn| {
        conversations::unbind_conversation(conn, &thread_id)
    })
    .await
}

/// 发消息前按 thread 的绑定读出团队快照。
pub(crate) async fn resolve_team_turn(
    user_root: PathBuf,
    thread_id: String,
    direct_member_ids: Vec<String>,
) -> CommandResult<TeamTurnContext> {
    with_store(user_root, move |conn| {
        runtime::resolve_turn(conn, &thread_id, &direct_member_ids)
    })
    .await
}
