use crate::commands::error::{CommandResult, SerializableError};
use crate::plugin::workspace::PluginWorkspaceError;
use crate::state::AppState;
use tauri::State;

/// 采样有 Windows（[`sample_windows`]）与 macOS（`system_metrics_macos`，§87）实现，但类型必须跨平台参与 specta
/// 导出，否则 macOS 生成的 TS 会缺这一条、`check:codegen` 直接失配。
#[derive(Debug, Clone, serde::Serialize, specta::Type)]
#[cfg_attr(not(any(windows, target_os = "macos")), allow(dead_code))]
pub struct SystemMetricsSample {
    pub sampled_at: String,
    pub cpu_percent: f64,
    pub memory_percent: f64,
    pub uptime_seconds: u64,
}

#[cfg(target_os = "windows")]
#[derive(Clone, Copy)]
struct CpuTimes {
    idle: u64,
    total: u64,
}

#[cfg(target_os = "windows")]
fn filetime_value(value: windows_sys::Win32::Foundation::FILETIME) -> u64 {
    ((value.dwHighDateTime as u64) << 32) | value.dwLowDateTime as u64
}

#[cfg(target_os = "windows")]
pub(super) fn sample_windows() -> Result<SystemMetricsSample, String> {
    use std::sync::{Mutex, OnceLock};
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::SystemInformation::{
        GetTickCount64, GlobalMemoryStatusEx, MEMORYSTATUSEX,
    };
    use windows_sys::Win32::System::Threading::GetSystemTimes;

    static PREVIOUS_CPU: OnceLock<Mutex<Option<CpuTimes>>> = OnceLock::new();

    let mut idle = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    let mut memory = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..MEMORYSTATUSEX::default()
    };
    // SAFETY: all pointers reference initialized, correctly sized Windows ABI structs.
    if unsafe { GetSystemTimes(&mut idle, &mut kernel, &mut user) } == 0 {
        return Err("GetSystemTimes failed".to_string());
    }
    // SAFETY: dwLength is initialized as required by GlobalMemoryStatusEx.
    if unsafe { GlobalMemoryStatusEx(&mut memory) } == 0 {
        return Err("GlobalMemoryStatusEx failed".to_string());
    }

    let current = CpuTimes {
        idle: filetime_value(idle),
        total: filetime_value(kernel).saturating_add(filetime_value(user)),
    };
    let mut previous = PREVIOUS_CPU
        .get_or_init(|| Mutex::new(None))
        .lock()
        .map_err(|_| "CPU sample state is unavailable".to_string())?;
    let cpu_percent = previous
        .replace(current)
        .and_then(|before| {
            let total = current.total.saturating_sub(before.total);
            let idle = current.idle.saturating_sub(before.idle);
            (total > 0).then(|| {
                (100.0 * total.saturating_sub(idle) as f64 / total as f64).clamp(0.0, 100.0)
            })
        })
        .unwrap_or(0.0);
    let memory_percent = if memory.ullTotalPhys == 0 {
        0.0
    } else {
        (100.0 * memory.ullTotalPhys.saturating_sub(memory.ullAvailPhys) as f64
            / memory.ullTotalPhys as f64)
            .clamp(0.0, 100.0)
    };

    Ok(SystemMetricsSample {
        sampled_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        cpu_percent,
        memory_percent,
        // SAFETY: GetTickCount64 has no parameters and returns milliseconds since OS boot.
        uptime_seconds: unsafe { GetTickCount64() } / 1_000,
    })
}

#[derive(Debug, Clone, serde::Deserialize, specta::Type)]
pub struct PluginHostServiceInvokeRequest {
    pub plugin_id: String,
    pub instance_id: Option<String>,
    pub service_id: String,
    pub method: String,
    pub params_json: String,
}

/// 插件 sandbox surface 的统一 Host Service 调度入口。顶部栏只转发经过 Bridge
/// 校验的 service/method；每个服务在这里独立校验细粒度权限。
#[tauri::command]
#[specta::specta]
pub async fn plugin_host_service_invoke(
    state: State<'_, AppState>,
    request: PluginHostServiceInvokeRequest,
) -> CommandResult<String> {
    let is_net_fetch = request.service_id == crate::plugin::host_net::SERVICE_ID
        && request.method == crate::plugin::host_net::METHOD_FETCH;
    let params_limit = if is_net_fetch {
        crate::plugin::host_net::MAX_FETCH_PARAMS_JSON_BYTES
    } else {
        64 * 1024
    };
    let params_ok = if is_net_fetch {
        request.params_json.trim_start().starts_with('{')
    } else {
        serde_json::from_str::<serde_json::Value>(&request.params_json)
            .is_ok_and(|value| value.is_object())
    };
    if request.params_json.len() > params_limit || !params_ok {
        return Err(SerializableError::new(
            "PLUGIN_HOST_SERVICE_INVALID_REQUEST",
            "service params must be a bounded JSON object",
        ));
    }
    if super::plugin_host_preview::routes_to_preview(&state, &request) {
        return super::plugin_host_preview::invoke(&state, &request).await;
    }
    let record = state
        .plugin_manager
        .registry()
        .get(&request.plugin_id)
        .map_err(|error| SerializableError::new("PLUGIN_HOST_SERVICE_FAILED", error.to_string()))?
        .filter(|record| record.status == "enabled")
        .ok_or_else(|| {
            SerializableError::new("PLUGIN_HOST_SERVICE_DENIED", "plugin is not enabled")
        })?;
    let permission = |permission: &str| {
        record
            .manifest
            .requested_permissions
            .iter()
            .find(|item| item.permission == permission && item.worker == "host")
    };
    let granted = |permission: &str| {
        state
            .plugin_manager
            .registry()
            .host_permission_granted(&request.plugin_id, permission)
            .map_err(|error| {
                SerializableError::new("PLUGIN_HOST_SERVICE_FAILED", error.to_string())
            })
    };
    match (request.service_id.as_str(), request.method.as_str()) {
        ("host.system_metrics", "sample")
            if permission(crate::plugin::host_permissions::HOST_PERMISSION_SYSTEM_METRICS_READ)
                .is_some()
                && granted(
                    crate::plugin::host_permissions::HOST_PERMISSION_SYSTEM_METRICS_READ,
                )? =>
        {
            #[cfg(target_os = "windows")]
            {
                let sample = sample_windows().map_err(|message| {
                    SerializableError::retryable("SYSTEM_METRICS_SAMPLE_FAILED", message)
                })?;
                serde_json::to_string(&sample).map_err(|error| {
                    SerializableError::new("PLUGIN_HOST_SERVICE_FAILED", error.to_string())
                })
            }
            // macOS 采样见 system_metrics_macos（保护清单 §87）。
            #[cfg(target_os = "macos")]
            {
                let sample = super::system_metrics_macos::sample_macos().map_err(|message| {
                    SerializableError::retryable("SYSTEM_METRICS_SAMPLE_FAILED", message)
                })?;
                serde_json::to_string(&sample).map_err(|error| {
                    SerializableError::new("PLUGIN_HOST_SERVICE_FAILED", error.to_string())
                })
            }
            #[cfg(not(any(target_os = "windows", target_os = "macos")))]
            {
                Err(SerializableError::new(
                    "SYSTEM_METRICS_UNSUPPORTED",
                    "system metrics are not supported on this platform",
                ))
            }
        }
        ("host.system_metrics", "sample") => Err(SerializableError::new(
            "PLUGIN_HOST_SERVICE_DENIED",
            "system.metrics.read is not granted",
        )),
        (crate::plugin::host_net::SERVICE_ID, crate::plugin::host_net::METHOD_FETCH) => {
            if permission(crate::plugin::host_permissions::HOST_PERMISSION_NET_FETCH).is_none() {
                return Err(SerializableError::new(
                    "PLUGIN_HOST_SERVICE_DENIED",
                    "net.fetch is not granted to the host surface",
                ));
            }
            if !granted(crate::plugin::host_permissions::HOST_PERMISSION_NET_FETCH)? {
                return Err(SerializableError::new(
                    "PLUGIN_HOST_SERVICE_DENIED",
                    "net.fetch Host grant is denied",
                ));
            }
            let policy = crate::plugin::host_net::host_surface_policy(
                state.plugin_manager.registry(),
                &record.manifest,
            )
            .map_err(|error| {
                SerializableError::new("PLUGIN_HOST_SERVICE_FAILED", error.to_string())
            })?;
            let fetched = crate::plugin::host_net::fetch(&request.params_json, policy).await?;
            if fetched.response_type() != crate::plugin::host_net::HostNetResponseType::Blob {
                return fetched.serialize_inline();
            }
            let instance_id = request.instance_id.as_deref().ok_or_else(|| {
                SerializableError::new(
                    crate::plugin::codes::PLUGIN_HOST_NET_BLOB_UNAVAILABLE,
                    "Blob response requires an active Plugin Workspace instance",
                )
            })?;
            let blob = state
                .plugin_workspace
                .blob_import_bytes_for_plugin(
                    instance_id,
                    Some(&request.plugin_id),
                    fetched.bytes(),
                    None,
                    fetched.content_type(),
                )
                .map_err(net_blob_error)?;
            fetched.serialize_blob(blob)
        }
        _ => Err(SerializableError::new(
            "PLUGIN_HOST_SERVICE_NOT_FOUND",
            "host service or method is not available",
        )),
    }
}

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

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;

    #[test]
    fn windows_sample_is_bounded_and_uses_system_uptime() {
        let _first = sample_windows().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        let sample = sample_windows().unwrap();
        assert!((0.0..=100.0).contains(&sample.cpu_percent));
        assert!((0.0..=100.0).contains(&sample.memory_percent));
        assert!(sample.uptime_seconds > 0);
        assert!(sample.sampled_at.ends_with('Z'));
    }

    #[test]
    fn net_blob_errors_preserve_quota_and_retryability() {
        let quota = net_blob_error(crate::plugin::workspace::PluginWorkspaceError::QuotaExceeded);
        assert_eq!(
            quota.code,
            crate::plugin::generated_workspace_protocol::errors::
                PLUGIN_WORKSPACE_STORAGE_QUOTA_EXCEEDED
        );
        let storage = net_blob_error(crate::plugin::workspace::PluginWorkspaceError::Storage);
        assert!(storage.retryable);
    }
}
