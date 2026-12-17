//! `workspace_search_start` 的领域逻辑（命令层
//! 只做参数透传 + 结果映射，业务规则全部在这里）。

use super::codes;
use super::constants::{MAX_CONTEXT, MODE_CONTENT, MODE_FILES};
use super::registry;
use super::resolve::{resolve_active_workspace, ResolvedWorkspace};
use super::types::{WorkspaceSearchRequest, WorkspaceSearchResult};
use crate::commands::error::SerializableError;
use crate::state::AppState;

fn validate_request(req: &WorkspaceSearchRequest) -> Result<(), SerializableError> {
    if req.search_id.trim().is_empty() {
        return Err(SerializableError::new(
            codes::WORKSPACE_SEARCH_INVALID_REQUEST,
            "searchId is required",
        ));
    }
    if req.query.is_empty() {
        return Err(SerializableError::new(
            codes::WORKSPACE_SEARCH_INVALID_REQUEST,
            "query is required",
        ));
    }
    if !matches!(req.mode.as_str(), MODE_CONTENT | MODE_FILES) {
        return Err(SerializableError::new(
            codes::WORKSPACE_SEARCH_INVALID_REQUEST,
            "mode must be 'content' or 'files'",
        ));
    }
    if req.context > MAX_CONTEXT * 10 {
        // 上限本身在 rg_args 里夹取；这里只挡住明显异常的巨大值，避免把
        // 荒谬输入一路带进日志 / 下游。
        return Err(SerializableError::new(
            codes::WORKSPACE_SEARCH_INVALID_REQUEST,
            "context is unreasonably large",
        ));
    }
    Ok(())
}

/// `workspace_search_start` 领域实现。
pub async fn start(
    state: &AppState,
    window_label: &str,
    req: WorkspaceSearchRequest,
) -> Result<WorkspaceSearchResult, SerializableError> {
    validate_request(&req)?;

    let (workspace_uuid, resolved) =
        resolve_active_workspace(state, window_label, req.workspace_uuid.as_deref()).await?;
    let workspace_key = resolved.registry_key(&workspace_uuid);

    let cancel_rx = registry::start(&workspace_key, &req.search_id).await;

    tracing::info!(
        search_id = %req.search_id,
        workspace_uuid = %workspace_uuid,
        mode = %req.mode,
        "workspace_search_start"
    );

    let result = match &resolved {
        ResolvedWorkspace::Local { root } => {
            super::engine_local::run(&state.resource_dir, root, &req, cancel_rx).await
        }
        ResolvedWorkspace::Ssh { profile_id, root } => {
            super::engine_remote::run(state, profile_id, root, &req, cancel_rx).await
        }
    };

    registry::finish(&workspace_key, &req.search_id).await;

    match &result {
        Ok(r) => tracing::info!(
            search_id = %req.search_id,
            status = %r.status,
            file_count = r.files.len(),
            match_count = r.match_count,
            degraded = r.degraded,
            "workspace_search_done"
        ),
        Err(e) => {
            tracing::warn!(search_id = %req.search_id, code = %e.code, "workspace_search_failed")
        }
    }

    result
}
