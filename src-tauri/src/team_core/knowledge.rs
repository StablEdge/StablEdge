//! 角色自己的资料：记忆、经验（只看与删）、资料文件（导入、删除，导入后请 sidecar 解析）。
//! 自 `team_role_memory.rs` / `team_role_library.rs` 抽出，图形版命令与终端桥共用。
//!
//! 写操作的调用方已持作用域读锁；[`import_files`] 例外：复制完文件就要走网络，所以
//! 调用方只核对作用域，复制那一步由调用方传进来的锁守着（见函数说明）。

use super::with_store;
use crate::commands::agent::constants::sidecar_routes;
use crate::commands::error::CommandResult;
use crate::state::AppState;
use crate::team::codes::{TeamError, TEAM_ROLE_NOT_FOUND};
use crate::team::constants::{
    EXPERIENCE_MAX_ENTRIES, KNOWLEDGE_INDEX_TIMEOUT_SECS, ROLE_MEMORY_MAX_ENTRIES,
};
use crate::team::model::TeamRoleDeleteOutcome;
use crate::team::role_experience::{self, RoleExperience};
use crate::team::role_knowledge::{self, KnowledgeListing};
use crate::team::role_memory::{self, RoleMemoryEntry};
use crate::team::roles::{self, get_role};
use serde::Serialize;
use std::path::PathBuf;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RoleMemoryList {
    /// 按记下的先后。
    pub entries: Vec<RoleMemoryEntry>,
    pub max_entries: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RoleExperienceList {
    /// 最近改过的在前。
    pub entries: Vec<RoleExperience>,
    pub max_entries: i64,
}

fn require_role(conn: &rusqlite::Connection, role_id: &str) -> Result<(), TeamError> {
    if get_role(conn, role_id)?.is_none() {
        return Err(TeamError::new(TEAM_ROLE_NOT_FOUND, "角色不存在"));
    }
    Ok(())
}

/// 某个角色的全部记忆。
pub(crate) async fn memory_list(
    state: &AppState,
    role_id: String,
) -> CommandResult<RoleMemoryList> {
    with_store(state.user_root(), move |conn| {
        require_role(conn, &role_id)?;
        Ok(RoleMemoryList {
            entries: role_memory::list_role_memory(conn, &role_id)?,
            max_entries: ROLE_MEMORY_MAX_ENTRIES,
        })
    })
    .await
}

/// 删掉角色的一条记忆。
pub(crate) async fn memory_delete(
    state: &AppState,
    role_id: String,
    memory_id: String,
) -> CommandResult<()> {
    with_store(state.user_root(), move |conn| {
        role_memory::forget_role_memory(conn, &role_id, &memory_id, None)
    })
    .await
}

pub(crate) async fn experience_list(
    state: &AppState,
    role_id: String,
) -> CommandResult<RoleExperienceList> {
    with_store(state.user_root(), move |conn| {
        require_role(conn, &role_id)?;
        Ok(RoleExperienceList {
            entries: role_experience::list_experience(conn, &role_id)?,
            max_entries: EXPERIENCE_MAX_ENTRIES,
        })
    })
    .await
}

pub(crate) async fn experience_delete(
    state: &AppState,
    role_id: String,
    experience_id: String,
) -> CommandResult<()> {
    with_store(state.user_root(), move |conn| {
        role_experience::delete_experience(conn, &role_id, &experience_id)
    })
    .await
}

pub(crate) async fn knowledge_list(
    state: &AppState,
    role_id: String,
) -> CommandResult<KnowledgeListing> {
    let user_root = state.user_root();
    with_store(user_root.clone(), move |conn| {
        require_role(conn, &role_id)?;
        role_knowledge::list_files(&user_root, &role_id)
    })
    .await
}

/// 请 sidecar 解析这个角色的资料；sidecar 没起来、出错或超时都只记日志，列表照常返回。
async fn request_index(state: &AppState, role_id: &str) {
    let Some(generation) = *state.sidecar_generation.read().await else {
        return;
    };
    let client = crate::sidecar::SidecarHttp::with_timeout(std::time::Duration::from_secs(
        KNOWLEDGE_INDEX_TIMEOUT_SECS,
    ))
    .pinned(generation);
    let result = client
        .post(sidecar_routes::AGENT_TEAM_ROLE_KNOWLEDGE_INDEX)
        .json(&serde_json::json!({ "role_id": role_id }))
        .send()
        .await
        .and_then(crate::sidecar::SidecarResponse::error_for_status);
    if let Err(error) = result {
        tracing::warn!("team_role_knowledge_import: 资料解析没完成：{error}");
    }
}

/// 复制文件进角色的资料文件夹（同名覆盖），请 sidecar 解析，返回更新后的列表。
///
/// `guard` 是调用方拿的作用域读锁：复制完就放掉，解析请求在锁外发（`scope_guard.rs`
/// 要求不在网络 I/O 期间持锁）。
pub(crate) async fn import_files<G>(
    state: &AppState,
    guard: G,
    role_id: String,
    paths: Vec<String>,
) -> CommandResult<KnowledgeListing> {
    let user_root = state.user_root();
    let role = role_id.clone();
    with_store(user_root.clone(), move |conn| {
        require_role(conn, &role)?;
        let sources: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
        role_knowledge::import_files(&user_root, &role, &sources)
    })
    .await?;
    drop(guard);
    request_index(state, &role_id).await;
    let user_root = state.user_root();
    with_store(user_root.clone(), move |_| {
        role_knowledge::list_files(&user_root, &role_id)
    })
    .await
}

/// 删除角色（调用方已持作用域读锁）；还有团队在用时不删，带回这些团队名。删掉后连同他的私有资料
/// 一起清掉，资料没删干净只记日志。
pub(crate) async fn delete_role(
    state: &AppState,
    role_id: String,
) -> CommandResult<TeamRoleDeleteOutcome> {
    let user_root = state.user_root();
    with_store(user_root.clone(), move |conn| {
        let outcome = roles::delete_role(conn, &role_id)?;
        if outcome.deleted {
            if let Err(error) = role_knowledge::remove_role_data(&user_root, &role_id) {
                tracing::warn!("team_role_delete: 角色资料没删干净：{error}");
            }
        }
        Ok(outcome)
    })
    .await
}

pub(crate) async fn knowledge_delete(
    state: &AppState,
    role_id: String,
    name: String,
) -> CommandResult<KnowledgeListing> {
    let user_root = state.user_root();
    with_store(user_root.clone(), move |_| {
        role_knowledge::delete_file(&user_root, &role_id, &name)?;
        role_knowledge::list_files(&user_root, &role_id)
    })
    .await
}
