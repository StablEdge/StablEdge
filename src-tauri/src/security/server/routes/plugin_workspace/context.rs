use axum::Json;

use super::action_error::WorkspaceActionError;
use crate::security::server::SecurityState;

/// `get_context`：校验宿主签发的界面绑定后读当前 snapshot（自主路由文件原样迁出）。
pub(super) fn get_context(
    state: &SecurityState,
    instance_id: &str,
    plugin_id: &str,
    workspace_id: &str,
    snapshot_version: u64,
    skill_name: &str,
) -> Result<Json<serde_json::Value>, WorkspaceActionError> {
    state
        .plugin_workspace
        .validate_agent_binding(
            instance_id,
            plugin_id,
            workspace_id,
            snapshot_version,
            skill_name,
        )
        .map_err(WorkspaceActionError::from_workspace)?;
    let context = state
        .plugin_workspace
        .get_context(instance_id)
        .map_err(WorkspaceActionError::from_workspace)?;
    tracing::info!(
        event = "plugin_workspace_context_read",
        instance_id = %instance_id,
        found = context.is_some(),
        "plugin workspace context audit"
    );
    Ok(Json(serde_json::json!({ "context": context })))
}
