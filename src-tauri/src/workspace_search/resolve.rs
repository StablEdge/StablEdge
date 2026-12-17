//! 检索/替换根目录解析：只信任 Host 侧状态，前端不能传任意路径。
//!
//! 流程：读调用窗口的当前项目 → 若请求携带 `workspace_uuid` 必须与之
//! 一致（防止前端在别的工作区展示时偷偷检索另一个工作区）→ 按
//! `kind` 分流本地 / SSH，本地路径再过一遍 `FileSecurityGuard::validate_path`
//! 兜底（双重校验，防止 workspace 记录本身被污染）。
//!
//! 没有激活工作区时不报错，而是回退到 `projects_home`：文件树在这种「全局
//! 工作区」下展示的正是该目录，检索根必须与之同源。

use super::codes;
use super::constants::GLOBAL_WORKSPACE_UUID;
use crate::commands::error::SerializableError;
use crate::state::AppState;
use crate::storage::db::constants::{WORKSPACE_KIND_LOCAL, WORKSPACE_KIND_SSH};
use std::path::PathBuf;

/// 已解析的检索/替换目标：本地绝对路径，或 SSH `(profile_id, 远端项目根)`。
#[derive(Debug, Clone)]
pub enum ResolvedWorkspace {
    Local { root: PathBuf },
    Ssh { profile_id: String, root: String },
}

impl ResolvedWorkspace {
    /// 用于并发注册表 / token 存储的稳定 key（同一工作区始终返回同一值）。
    pub fn registry_key(&self, uuid: &str) -> String {
        format!("ws:{uuid}")
    }
}

/// 全局工作区（无激活项目）：检索根回退到 `projects_home`，与文件树同源。
async fn resolve_global_workspace(
    state: &AppState,
    workspace_uuid: Option<&str>,
) -> Result<(String, ResolvedWorkspace), SerializableError> {
    // 无激活工作区时前端只能传 null；带 uuid 说明前后端状态已不一致。
    if workspace_uuid.is_some() {
        return Err(SerializableError::new(
            codes::WORKSPACE_SEARCH_WORKSPACE_MISMATCH,
            "workspaceUuid does not match the active workspace",
        ));
    }

    let home = crate::storage::projects_home::projects_home_state(&state.user_root())
        .map_err(|e| SerializableError::internal(codes::WORKSPACE_SEARCH_NO_ACTIVE_WORKSPACE, e))?
        .path
        .ok_or_else(|| {
            SerializableError::new(
                codes::WORKSPACE_SEARCH_NO_ACTIVE_WORKSPACE,
                "no active workspace and projects_home is not configured",
            )
        })?;

    let guard = state.fs_guard.read().await;
    let validated = guard
        .validate_path(&home.to_string_lossy())
        .map_err(|e| SerializableError::new(codes::WORKSPACE_SEARCH_PATH_DENIED, e.to_string()))?;
    Ok((
        GLOBAL_WORKSPACE_UUID.to_string(),
        ResolvedWorkspace::Local { root: validated },
    ))
}

/// 解析并校验检索根：读激活工作区 → 校验 `workspace_uuid` 一致 → 分流。
///
/// 无激活工作区不再直接报错：文件树在这种「全局工作区」下展示的是
/// `projects_home`，检索必须落在同一根上，否则用户看得到文件却搜不到内容。
pub async fn resolve_active_workspace(
    state: &AppState,
    window_label: &str,
    workspace_uuid: Option<&str>,
) -> Result<(String, ResolvedWorkspace), SerializableError> {
    let row =
        match crate::storage::window_workspaces::active_row_for(&state.user_root(), window_label)
            .map_err(|e| {
                SerializableError::internal(codes::WORKSPACE_SEARCH_NO_ACTIVE_WORKSPACE, e)
            })? {
            Some(row) => row,
            None => return resolve_global_workspace(state, workspace_uuid).await,
        };

    if let Some(requested) = workspace_uuid {
        if requested != row.uuid {
            return Err(SerializableError::new(
                codes::WORKSPACE_SEARCH_WORKSPACE_MISMATCH,
                "workspaceUuid does not match the active workspace",
            ));
        }
    }

    match row.kind.as_str() {
        WORKSPACE_KIND_LOCAL => {
            let guard = state.fs_guard.read().await;
            let validated = guard
                .validate_path(&row.path.to_string_lossy())
                .map_err(|e| {
                    SerializableError::new(codes::WORKSPACE_SEARCH_PATH_DENIED, e.to_string())
                })?;
            Ok((row.uuid, ResolvedWorkspace::Local { root: validated }))
        }
        WORKSPACE_KIND_SSH => {
            let profile_id = row.ssh_profile_id.clone().ok_or_else(|| {
                SerializableError::internal(
                    codes::WORKSPACE_SEARCH_PATH_DENIED,
                    "ssh workspace missing ssh_profile_id",
                )
            })?;
            let remote_path = row.path.to_string_lossy().to_string();
            {
                let guard = state.fs_guard.read().await;
                guard
                    .validate_remote_path(&profile_id, &remote_path)
                    .map_err(|e| {
                        SerializableError::new(codes::WORKSPACE_SEARCH_PATH_DENIED, e.to_string())
                    })?;
            }
            Ok((
                row.uuid,
                ResolvedWorkspace::Ssh {
                    profile_id,
                    root: remote_path,
                },
            ))
        }
        other => Err(SerializableError::internal(
            codes::WORKSPACE_SEARCH_PATH_DENIED,
            format!("unsupported workspace kind: {other}"),
        )),
    }
}

/// 校验单个候选路径是否落在当前 `resolved` 工作区之内——不能只信任
/// 「候选路径来自我们自己上一次检索的结果」，因为替换请求允许前端携带
/// `selectedPaths` 覆盖候选集，必须重新过一遍安全校验（防止越权读/写）。
pub async fn ensure_path_in_workspace(
    state: &AppState,
    resolved: &ResolvedWorkspace,
    path: &str,
) -> Result<(), SerializableError> {
    match resolved {
        ResolvedWorkspace::Local { .. } => {
            let guard = state.fs_guard.read().await;
            guard.validate_path(path).map(|_| ()).map_err(|e| {
                SerializableError::new(codes::WORKSPACE_SEARCH_PATH_DENIED, e.to_string())
            })
        }
        ResolvedWorkspace::Ssh { profile_id, .. } => {
            let guard = state.fs_guard.read().await;
            guard.validate_remote_path(profile_id, path).map_err(|e| {
                SerializableError::new(codes::WORKSPACE_SEARCH_PATH_DENIED, e.to_string())
            })
        }
    }
}
