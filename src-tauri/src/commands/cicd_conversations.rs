//! CI/CD 对话命令（薄入口，方案 §13.1）：列出绑定 / 把新对话绑定到本地 Git 仓库。
//!
//! 校验与存储在 [`crate::cicd::conversations`]；对话 / 项目删除时的清理挂在
//! `thread_delete` / `workspace_delete` 里（[`forget_threads`] / [`forget_workspace`]）。

#[cfg(feature = "gui")]
use std::path::Path;

#[cfg(feature = "gui")]
use tauri::State;

#[cfg(feature = "gui")]
use crate::cicd::codes;
#[cfg(feature = "gui")]
use crate::cicd::conversations::{self, CicdConversation};
use crate::cicd::store::CicdStore;
#[cfg(feature = "gui")]
use crate::commands::error::{CommandResult, SerializableError};
#[cfg(feature = "gui")]
use crate::commands::git::to_serializable;
#[cfg(feature = "gui")]
use crate::state::AccountScopeToken;
use crate::state::AppState;

/// 全部 CI/CD 对话绑定。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn cicd_conversation_list(
    state: State<'_, AppState>,
) -> CommandResult<Vec<CicdConversation>> {
    CicdStore::new(&state.user_root())
        .conversations()
        .map_err(to_serializable)
}

/// 把对话绑定到它所属本地项目里的 Git 仓库；不可改绑。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn cicd_conversation_bind(
    state: State<'_, AppState>,
    thread_id: String,
    repo_root: String,
    scope_token: AccountScopeToken,
) -> CommandResult<CicdConversation> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        &state,
        Some(&scope_token),
        "cicd_conversation_bind",
    )?;
    let user_root = state.user_root();
    let now = chrono::Utc::now().timestamp_millis();
    tokio::task::spawn_blocking(move || {
        conversations::bind(
            &CicdStore::new(&user_root),
            &user_root,
            &thread_id,
            Path::new(&repo_root),
            now,
        )
    })
    .await
    .map_err(|e| {
        SerializableError::new(codes::STORE_FAILED, format!("cicd_conversation_bind: {e}"))
    })?
    .map_err(to_serializable)
}

/// 本地项目里可绑定的 Git 仓库根（项目根本身在前，再列项目内的独立子仓库）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn cicd_repo_candidates(
    state: State<'_, AppState>,
    workspace_uuid: String,
) -> CommandResult<Vec<String>> {
    let user_root = state.user_root();
    tokio::task::spawn_blocking(move || conversations::repo_candidates(&user_root, &workspace_uuid))
        .await
        .map_err(|e| {
            SerializableError::new(codes::STORE_FAILED, format!("cicd_repo_candidates: {e}"))
        })?
        .map_err(to_serializable)
}

/// 对话已删除：清理其 CI/CD 绑定。尽力而为，失败只记日志（删除本身已成功）。
pub(crate) fn forget_threads(state: &AppState, thread_ids: &[String]) {
    if let Err(e) = CicdStore::new(&state.user_root()).forget_conversations(thread_ids) {
        tracing::warn!(code = e.code, "cicd: 清理对话绑定失败");
    }
}

/// 项目已删除：清理该项目下的 CI/CD 绑定。尽力而为。
pub(crate) fn forget_workspace(state: &AppState, workspace_uuid: &str) {
    if let Err(e) =
        CicdStore::new(&state.user_root()).forget_workspace_conversations(workspace_uuid)
    {
        tracing::warn!(code = e.code, "cicd: 清理项目下的对话绑定失败");
    }
}
