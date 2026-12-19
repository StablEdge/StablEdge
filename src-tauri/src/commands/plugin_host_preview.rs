//! `plugin_host_service_invoke` 的工作室预览分支，只做调用：判定在
//! `plugin/workspace/preview_host_service.rs`（实例 id、登记、声明、授权），执行复用正式路径的
//! 采样与联网实现；blob 型响应导入到保留 id 的预览会话名下。

use crate::commands::error::{CommandResult, SerializableError};
use crate::plugin::host_net::{self, HostNetResponseType};
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin::workspace::PreviewHostCall;
use crate::state::AppState;

use super::system_metrics::{net_blob_error, PluginHostServiceInvokeRequest};

// 与正式路径同一组错误码，取值集中在 `plugin/codes.rs`。
#[cfg(any(target_os = "windows", target_os = "macos"))]
use crate::plugin::codes::{PLUGIN_HOST_SERVICE_FAILED, SYSTEM_METRICS_SAMPLE_FAILED};
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
use crate::plugin::codes::{SYSTEM_METRICS_UNSUPPORTED, SYSTEM_METRICS_UNSUPPORTED_MESSAGE};

/// 这次调用是否由预览分支处理（见 `PluginWorkspaceService::routes_to_studio_preview`）。
pub(super) fn routes_to_preview(
    state: &AppState,
    request: &PluginHostServiceInvokeRequest,
) -> bool {
    state
        .plugin_workspace
        .routes_to_studio_preview(&request.plugin_id, request.instance_id.as_deref())
}

pub(super) async fn invoke(
    state: &AppState,
    request: &PluginHostServiceInvokeRequest,
) -> CommandResult<String> {
    let call = state.plugin_workspace.authorize_preview_host_service(
        request.instance_id.as_deref(),
        &request.service_id,
        &request.method,
    )?;
    match call {
        PreviewHostCall::SystemMetricsSample => sample_json(),
        PreviewHostCall::NetFetch {
            instance_id,
            policy,
        } => {
            let fetched = host_net::fetch(&request.params_json, policy).await?;
            if fetched.response_type() != HostNetResponseType::Blob {
                return fetched.serialize_inline();
            }
            let blob = state
                .plugin_workspace
                .blob_import_bytes_for_plugin(
                    &instance_id,
                    Some(STUDIO_PREVIEW_PLUGIN_ID),
                    fetched.bytes(),
                    None,
                    fetched.content_type(),
                )
                .map_err(net_blob_error)?;
            fetched.serialize_blob(blob)
        }
    }
}

#[cfg(target_os = "windows")]
fn sample_json() -> CommandResult<String> {
    let sample = super::system_metrics::sample_windows()
        .map_err(|message| SerializableError::retryable(SYSTEM_METRICS_SAMPLE_FAILED, message))?;
    serde_json::to_string(&sample)
        .map_err(|error| SerializableError::new(PLUGIN_HOST_SERVICE_FAILED, error.to_string()))
}

// macOS 采样（保护清单 §87）。
#[cfg(target_os = "macos")]
fn sample_json() -> CommandResult<String> {
    let sample = super::system_metrics_macos::sample_macos()
        .map_err(|message| SerializableError::retryable(SYSTEM_METRICS_SAMPLE_FAILED, message))?;
    serde_json::to_string(&sample)
        .map_err(|error| SerializableError::new(PLUGIN_HOST_SERVICE_FAILED, error.to_string()))
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn sample_json() -> CommandResult<String> {
    Err(SerializableError::new(
        SYSTEM_METRICS_UNSUPPORTED,
        SYSTEM_METRICS_UNSUPPORTED_MESSAGE,
    ))
}
