use axum::{http::StatusCode, response::IntoResponse, Json};

use crate::issues::indirect_gate::IndirectDenied;
use crate::plugin::generated_workspace_protocol::errors as workspace_codes;
use crate::plugin::workspace::{PluginWorkspaceError, PLUGIN_PACKAGE_FILES_MISSING};

pub(crate) struct WorkspaceActionError {
    pub(super) status: StatusCode,
    pub(super) body: serde_json::Value,
}

impl WorkspaceActionError {
    pub(super) fn from_workspace(error: PluginWorkspaceError) -> Self {
        let status = workspace_status(&error);
        let (code, message, details) = match error {
            PluginWorkspaceError::KvItemTooLarge {
                key,
                actual_bytes,
                limit_bytes,
            } => (
                workspace_codes::PLUGIN_WORKSPACE_KV_ITEM_TOO_LARGE,
                "插件 KV 项超过单项大小限制".to_string(),
                Some(serde_json::json!({
                    "key": key,
                    "actualBytes": actual_bytes,
                    "limitBytes": limit_bytes,
                })),
            ),
            PluginWorkspaceError::KvTotalQuotaExceeded {
                key,
                used_bytes,
                actual_bytes,
                projected_bytes,
                limit_bytes,
            } => (
                workspace_codes::PLUGIN_WORKSPACE_KV_TOTAL_QUOTA_EXCEEDED,
                "插件 KV 总存储额度已用完".to_string(),
                Some(serde_json::json!({
                    "key": key,
                    "usedBytes": used_bytes,
                    "actualBytes": actual_bytes,
                    "projectedBytes": projected_bytes,
                    "limitBytes": limit_bytes,
                })),
            ),
            PluginWorkspaceError::BlobItemTooLarge {
                actual_bytes,
                limit_bytes,
            } => (
                workspace_codes::PLUGIN_WORKSPACE_BLOB_ITEM_TOO_LARGE,
                "插件 Blob 超过单项大小限制".to_string(),
                Some(serde_json::json!({
                    "actualBytes": actual_bytes,
                    "limitBytes": limit_bytes,
                })),
            ),
            PluginWorkspaceError::BlobTotalQuotaExceeded {
                used_bytes,
                actual_bytes,
                projected_bytes,
                limit_bytes,
            } => (
                workspace_codes::PLUGIN_WORKSPACE_BLOB_TOTAL_QUOTA_EXCEEDED,
                "插件 Blob 总存储额度已用完".to_string(),
                Some(serde_json::json!({
                    "usedBytes": used_bytes,
                    "actualBytes": actual_bytes,
                    "projectedBytes": projected_bytes,
                    "limitBytes": limit_bytes,
                })),
            ),
            PluginWorkspaceError::ContextTooLarge {
                actual_bytes,
                limit_bytes,
            } => (
                workspace_codes::PLUGIN_WORKSPACE_CONTEXT_TOO_LARGE,
                "插件上下文快照超过单次发布上限".to_string(),
                Some(serde_json::json!({
                    "actualBytes": actual_bytes,
                    "limitBytes": limit_bytes,
                })),
            ),
            PluginWorkspaceError::QuotaExceeded => (
                workspace_codes::PLUGIN_WORKSPACE_STORAGE_QUOTA_EXCEEDED,
                "插件工作区存储额度已用完".to_string(),
                None,
            ),
            // 限流必须保留专用码 + retryable，Sidecar 才能区分“稍等再试”与“真失败”；
            // 曾落入 `other` 变成 REQUEST_FAILED / retryable=false，模型只会盲目重发。
            PluginWorkspaceError::RateLimited => (
                workspace_codes::PLUGIN_WORKSPACE_RATE_LIMITED,
                "插件工作区上下文发布过于频繁，请稍后重试并合并写入".to_string(),
                Some(serde_json::json!({ "scope": "publish" })),
            ),
            PluginWorkspaceError::ReadRateLimited => (
                workspace_codes::PLUGIN_WORKSPACE_RATE_LIMITED,
                "插件工作区上下文读取过于频繁，请稍后重试".to_string(),
                Some(serde_json::json!({ "scope": "read" })),
            ),
            PluginWorkspaceError::SnapshotNotUpdated => (
                workspace_codes::PLUGIN_WORKSPACE_SNAPSHOT_NOT_UPDATED,
                "动作已投递，但插件在生效窗口内未发布新的 snapshot；请先 get_context 核对版本，不要盲目重发"
                    .to_string(),
                Some(serde_json::json!({
                    "applyWindowMs": super::ACTION_APPLY_WINDOW.as_millis() as u64,
                })),
            ),
            PluginWorkspaceError::ActionEventInvalid {
                actual_bytes,
                limit_bytes,
            } => (
                workspace_codes::PLUGIN_WORKSPACE_ACTION_EVENT_INVALID,
                format!("动作事件名不能为空，且不超过 {limit_bytes} 字节"),
                Some(serde_json::json!({
                    "actualBytes": actual_bytes,
                    "limitBytes": limit_bytes,
                })),
            ),
            PluginWorkspaceError::ActionPayloadTooLarge {
                actual_bytes,
                limit_bytes,
            } => (
                workspace_codes::PLUGIN_WORKSPACE_ACTION_PAYLOAD_TOO_LARGE,
                "动作 payload 超过单条上限，请精简参数或分多次发送；大内容请改用 Blob"
                    .to_string(),
                Some(serde_json::json!({
                    "actualBytes": actual_bytes,
                    "limitBytes": limit_bytes,
                })),
            ),
            PluginWorkspaceError::PackageFilesMissing => (
                PLUGIN_PACKAGE_FILES_MISSING,
                "插件文件缺失或已损坏，重试不会好转；请提示用户重新安装或卸载这个插件".to_string(),
                Some(serde_json::json!({ "recovery": "reinstall_plugin" })),
            ),
            PluginWorkspaceError::SessionExpired => (
                workspace_codes::PLUGIN_WORKSPACE_SESSION_EXPIRED,
                "插件工作区会话已过期，请重建会话后重试".to_string(),
                Some(serde_json::json!({ "recovery": "reopen_workspace" })),
            ),
            other => (
                workspace_codes::PLUGIN_WORKSPACE_REQUEST_FAILED,
                other.to_string(),
                None,
            ),
        };
        let mut body = serde_json::json!({
            "code": code,
            "message": message,
            "retryable": retryable_for(code),
        });
        if let Some(details) = details {
            body["details"] = details;
        }
        Self { status, body }
    }
}

/// 限流可原样重试；会话过期需要调用方先重建 Workspace，再重试原调用。
fn retryable_for(code: &str) -> bool {
    matches!(
        code,
        workspace_codes::PLUGIN_WORKSPACE_RATE_LIMITED
            | workspace_codes::PLUGIN_WORKSPACE_SESSION_EXPIRED
    )
}

/// 受任务约束的会话被 issues 间接执行守门拒绝：403，码沿用 `ISSUE_INDIRECT_EXEC_DENIED` / `ISSUE_GATE_*`。
impl From<IndirectDenied> for WorkspaceActionError {
    fn from(denied: IndirectDenied) -> Self {
        Self {
            status: StatusCode::FORBIDDEN,
            body: serde_json::json!({
                "code": denied.code,
                "message": denied.message,
                "retryable": false,
            }),
        }
    }
}

/// 外部任务执行封顶拒绝（Q315）：403，码 `ISSUE_EXEC_CAP_DENIED`，形状同上。
impl From<crate::issues::exec_cap::ExecCapDenied> for WorkspaceActionError {
    fn from(denied: crate::issues::exec_cap::ExecCapDenied) -> Self {
        Self::from(IndirectDenied {
            code: denied.code,
            message: denied.message,
        })
    }
}

impl From<StatusCode> for WorkspaceActionError {
    fn from(status: StatusCode) -> Self {
        Self {
            status,
            body: serde_json::json!({
                "code": workspace_codes::PLUGIN_WORKSPACE_REQUEST_FAILED,
                "message": status.canonical_reason().unwrap_or("Plugin Workspace request failed"),
                "retryable": false,
            }),
        }
    }
}

impl IntoResponse for WorkspaceActionError {
    fn into_response(self) -> axum::response::Response {
        (self.status, Json(self.body)).into_response()
    }
}

pub(super) fn workspace_status(error: &PluginWorkspaceError) -> StatusCode {
    match error {
        PluginWorkspaceError::NotFound => StatusCode::NOT_FOUND,
        PluginWorkspaceError::Disabled
        | PluginWorkspaceError::PlacementDenied
        | PluginWorkspaceError::PermissionDenied => StatusCode::FORBIDDEN,
        PluginWorkspaceError::SessionExpired => StatusCode::UNAUTHORIZED,
        PluginWorkspaceError::UnsafePath | PluginWorkspaceError::ActionEventInvalid { .. } => {
            StatusCode::BAD_REQUEST
        }
        PluginWorkspaceError::AssetInvalid | PluginWorkspaceError::PackageFilesMissing => {
            StatusCode::UNPROCESSABLE_ENTITY
        }
        PluginWorkspaceError::KvItemTooLarge { .. }
        | PluginWorkspaceError::KvTotalQuotaExceeded { .. }
        | PluginWorkspaceError::BlobItemTooLarge { .. }
        | PluginWorkspaceError::BlobTotalQuotaExceeded { .. }
        | PluginWorkspaceError::ContextTooLarge { .. }
        | PluginWorkspaceError::ActionPayloadTooLarge { .. }
        | PluginWorkspaceError::QuotaExceeded => StatusCode::PAYLOAD_TOO_LARGE,
        PluginWorkspaceError::RateLimited | PluginWorkspaceError::ReadRateLimited => {
            StatusCode::TOO_MANY_REQUESTS
        }
        PluginWorkspaceError::SnapshotNotUpdated => StatusCode::UNPROCESSABLE_ENTITY,
        PluginWorkspaceError::Storage | PluginWorkspaceError::ExternalOpenFailed => {
            StatusCode::INTERNAL_SERVER_ERROR
        }
    }
}

#[cfg(test)]
#[path = "action_error_tests.rs"]
mod tests;
