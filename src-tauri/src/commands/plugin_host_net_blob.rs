//! 插件宿主 `net.fetch` 的 blob 型响应导入 Plugin Workspace 失败时，换成对外的错误码。
//! 正式路径（`system_metrics.rs` 的 `plugin_host_service_invoke`）和工作室预览
//! （`plugin_host_preview.rs`）共用这一份；用例留在 `system_metrics.rs`。

use crate::commands::error::SerializableError;
use crate::plugin::workspace::PluginWorkspaceError;

pub(super) fn net_blob_error(error: PluginWorkspaceError) -> SerializableError {
    use crate::plugin::generated_workspace_protocol::errors as workspace_codes;

    match error {
        PluginWorkspaceError::SessionExpired => SerializableError::new(
            workspace_codes::PLUGIN_WORKSPACE_SESSION_EXPIRED,
            "Plugin Workspace session is invalid or expired",
        ),
        PluginWorkspaceError::BlobItemTooLarge {
            actual_bytes,
            limit_bytes,
        } => SerializableError::new(
            "PLUGIN_WORKSPACE_BLOB_ITEM_TOO_LARGE",
            format!(
                "Plugin Workspace Blob is too large ({actual_bytes} > {limit_bytes} bytes)"
            ),
        ),
        PluginWorkspaceError::BlobTotalQuotaExceeded {
            projected_bytes,
            limit_bytes,
            ..
        } => SerializableError::new(
            "PLUGIN_WORKSPACE_BLOB_TOTAL_QUOTA_EXCEEDED",
            format!(
                "Plugin Workspace Blob quota would be exceeded ({projected_bytes} > {limit_bytes} bytes)"
            ),
        ),
        PluginWorkspaceError::QuotaExceeded => SerializableError::new(
            workspace_codes::PLUGIN_WORKSPACE_STORAGE_QUOTA_EXCEEDED,
            "Plugin Workspace Blob quota is exhausted",
        ),
        PluginWorkspaceError::Storage => SerializableError::retryable(
            crate::plugin::codes::PLUGIN_HOST_NET_BLOB_UNAVAILABLE,
            "Plugin Workspace Blob storage is unavailable",
        ),
        _ => SerializableError::new(
            crate::plugin::codes::PLUGIN_HOST_NET_BLOB_UNAVAILABLE,
            "Blob response requires a permitted media type and matching Workspace instance",
        ),
    }
}
