//! 插件工作区错误 → 前端 `SerializableError` 的映射（从 `workspace.rs` 拆出，逻辑未变）。

use crate::commands::error::{SerializableError, SerializableErrorDetails};
use crate::plugin::generated_workspace_protocol::errors as workspace_codes;
use crate::plugin::workspace::{PluginWorkspaceError, PLUGIN_PACKAGE_FILES_MISSING};

pub(super) fn workspace_error(error: PluginWorkspaceError) -> SerializableError {
    match error {
        PluginWorkspaceError::NotFound => {
            SerializableError::new("PLUGIN_WORKSPACE_NOT_FOUND", "插件工作区不存在")
        }
        PluginWorkspaceError::Disabled => {
            SerializableError::new("PLUGIN_WORKSPACE_DISABLED", "插件工作区未启用")
        }
        PluginWorkspaceError::PlacementDenied => SerializableError::new(
            "PLUGIN_WORKSPACE_PLACEMENT_DENIED",
            "插件不允许使用该工作区位置",
        ),
        PluginWorkspaceError::SessionExpired => {
            SerializableError::new("PLUGIN_WORKSPACE_SESSION_EXPIRED", "插件工作区会话已过期")
        }
        PluginWorkspaceError::UnsafePath | PluginWorkspaceError::AssetInvalid => {
            SerializableError::new("PLUGIN_WORKSPACE_ASSET_INVALID", "插件工作区资源无效")
        }
        PluginWorkspaceError::PackageFilesMissing => SerializableError::new(
            PLUGIN_PACKAGE_FILES_MISSING,
            "插件文件缺失或已损坏，请重新安装",
        ),
        PluginWorkspaceError::PermissionDenied => SerializableError::new(
            "PLUGIN_WORKSPACE_PERMISSION_DENIED",
            "插件工作区没有声明所需权限",
        ),
        PluginWorkspaceError::KvItemTooLarge {
            key,
            actual_bytes,
            limit_bytes,
        } => SerializableError::new(
            "PLUGIN_WORKSPACE_KV_ITEM_TOO_LARGE",
            format!("插件 KV 项 `{key}` 超过单项大小限制"),
        )
        .with_details(SerializableErrorDetails {
            key: Some(key),
            actual_bytes: Some(actual_bytes),
            limit_bytes: Some(limit_bytes),
            ..Default::default()
        }),
        PluginWorkspaceError::KvTotalQuotaExceeded {
            key,
            used_bytes,
            actual_bytes,
            projected_bytes,
            limit_bytes,
        } => SerializableError::new(
            "PLUGIN_WORKSPACE_KV_TOTAL_QUOTA_EXCEEDED",
            "插件 KV 总存储额度已用完",
        )
        .with_details(SerializableErrorDetails {
            key: Some(key),
            actual_bytes: Some(actual_bytes),
            limit_bytes: Some(limit_bytes),
            used_bytes: Some(used_bytes),
            projected_bytes: Some(projected_bytes),
            ..Default::default()
        }),
        PluginWorkspaceError::BlobItemTooLarge {
            actual_bytes,
            limit_bytes,
        } => SerializableError::new(
            "PLUGIN_WORKSPACE_BLOB_ITEM_TOO_LARGE",
            "插件 Blob 超过单项大小限制",
        )
        .with_details(SerializableErrorDetails {
            actual_bytes: Some(actual_bytes),
            limit_bytes: Some(limit_bytes),
            ..Default::default()
        }),
        PluginWorkspaceError::BlobTotalQuotaExceeded {
            used_bytes,
            actual_bytes,
            projected_bytes,
            limit_bytes,
        } => SerializableError::new(
            "PLUGIN_WORKSPACE_BLOB_TOTAL_QUOTA_EXCEEDED",
            "插件 Blob 总存储额度已用完",
        )
        .with_details(SerializableErrorDetails {
            actual_bytes: Some(actual_bytes),
            limit_bytes: Some(limit_bytes),
            used_bytes: Some(used_bytes),
            projected_bytes: Some(projected_bytes),
            ..Default::default()
        }),
        PluginWorkspaceError::ContextTooLarge {
            actual_bytes,
            limit_bytes,
        } => SerializableError::new(
            workspace_codes::PLUGIN_WORKSPACE_CONTEXT_TOO_LARGE,
            "插件上下文快照超过单次发布上限",
        )
        .with_details(SerializableErrorDetails {
            actual_bytes: Some(actual_bytes),
            limit_bytes: Some(limit_bytes),
            ..Default::default()
        }),
        PluginWorkspaceError::QuotaExceeded => SerializableError::new(
            "PLUGIN_WORKSPACE_STORAGE_QUOTA_EXCEEDED",
            "插件工作区存储额度已用完",
        ),
        // 限流是“稍后原样重试即可能成功”，必须带 retryable；读 / 写文案分开，
        // 否则只读过频也被告知写侧（发布上下文 / 上传文件 / 打开外部链接共用）请求过于频繁。
        PluginWorkspaceError::RateLimited => SerializableError::retryable(
            workspace_codes::PLUGIN_WORKSPACE_RATE_LIMITED,
            "插件工作区请求过于频繁，请稍后再试",
        ),
        PluginWorkspaceError::ReadRateLimited => SerializableError::retryable(
            workspace_codes::PLUGIN_WORKSPACE_RATE_LIMITED,
            "插件工作区上下文读取过于频繁",
        ),
        PluginWorkspaceError::SnapshotNotUpdated => SerializableError::new(
            workspace_codes::PLUGIN_WORKSPACE_SNAPSHOT_NOT_UPDATED,
            "插件在生效窗口内未发布新的 snapshot",
        ),
        PluginWorkspaceError::Storage => {
            SerializableError::retryable("PLUGIN_WORKSPACE_STORAGE_FAILED", "插件工作区存储失败")
        }
        PluginWorkspaceError::ExternalOpenFailed => SerializableError::retryable(
            "PLUGIN_EXTERNAL_OPEN_FAILED",
            "无法使用系统浏览器打开外链",
        ),
        PluginWorkspaceError::ActionEventInvalid {
            actual_bytes,
            limit_bytes,
        } => SerializableError::new(
            workspace_codes::PLUGIN_WORKSPACE_ACTION_EVENT_INVALID,
            "动作事件名为空或超过长度上限",
        )
        .with_details(limit_details(actual_bytes, limit_bytes)),
        PluginWorkspaceError::ActionPayloadTooLarge {
            actual_bytes,
            limit_bytes,
        } => SerializableError::new(
            workspace_codes::PLUGIN_WORKSPACE_ACTION_PAYLOAD_TOO_LARGE,
            "动作 payload 超过单条上限",
        )
        .with_details(limit_details(actual_bytes, limit_bytes)),
    }
}

fn limit_details(actual_bytes: u64, limit_bytes: u64) -> SerializableErrorDetails {
    SerializableErrorDetails {
        actual_bytes: Some(actual_bytes),
        limit_bytes: Some(limit_bytes),
        ..Default::default()
    }
}
