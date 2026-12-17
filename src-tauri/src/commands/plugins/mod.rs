// 只有命令壳的子模块整块只在图形版里编；终端桥要的插件列表（catalog / activation 的 `*_inner`）
// 和账号切换要的内置插件同步（builtin）两种组合都编。
mod activation;
#[cfg(feature = "gui")]
mod ai_runtime;
mod builtin;
mod catalog;
#[cfg(feature = "gui")]
pub(crate) mod chat_chip;
#[cfg(feature = "gui")]
pub(crate) mod chip_drag;
#[cfg(feature = "gui")]
mod control;
#[cfg(feature = "gui")]
mod credentials;
#[cfg(feature = "gui")]
mod editor;
#[cfg(feature = "gui")]
mod i18n;
#[cfg(feature = "gui")]
mod icon;
#[cfg(feature = "gui")]
mod install;
pub(crate) mod install_core;
#[cfg(feature = "gui")]
mod lifecycle;
pub(crate) mod lifecycle_core;
mod pack;
#[cfg(feature = "gui")]
mod schedules;
#[cfg(feature = "gui")]
mod starter;
mod starter_invoke_result;
// 示例卡「查看」浮层：在卡片旁开 iframe 浮层，只有图形版有。
#[cfg(feature = "gui")]
pub(crate) mod starter_view;
#[cfg(feature = "gui")]
pub(crate) mod topbar;
mod types;
#[cfg(feature = "gui")]
mod window;
#[cfg(feature = "gui")]
mod window_listen;
#[cfg(feature = "gui")]
mod window_messaging;
#[cfg(feature = "gui")]
mod window_relay;
#[cfg(feature = "gui")]
mod worker_lifecycle;
#[cfg(feature = "gui")]
mod worker_permission_grants;
#[cfg(feature = "gui")]
mod worker_service_grant;
#[cfg(feature = "gui")]
mod workers;
#[cfg(feature = "gui")]
mod workspace;
#[cfg(feature = "gui")]
mod workspace_capture;
mod workspace_error;
#[cfg(feature = "gui")]
mod workspace_permissions;

pub use activation::*;
#[cfg(feature = "gui")]
pub use ai_runtime::*;
pub(crate) use builtin::{purge_preview_for_account_switch, sync_builtin_and_sweep_preview};
pub use catalog::*;
#[cfg(feature = "gui")]
pub use control::*;
#[cfg(feature = "gui")]
pub use credentials::*;
#[cfg(feature = "gui")]
pub use editor::*;
#[cfg(feature = "gui")]
pub use i18n::*;
#[cfg(feature = "gui")]
pub use icon::*;
#[cfg(feature = "gui")]
pub use install::*;
#[cfg(feature = "gui")]
pub use lifecycle::*;
pub use pack::*;
#[cfg(feature = "gui")]
pub use schedules::*;
#[cfg(feature = "gui")]
pub use starter::*;
#[cfg(feature = "gui")]
pub use topbar::*;
#[cfg(feature = "gui")]
pub use window::*;
#[cfg(feature = "gui")]
pub use window_listen::*;
#[cfg(feature = "gui")]
pub use window_messaging::*;
#[cfg(feature = "gui")]
pub use window_relay::*;
#[cfg(feature = "gui")]
pub use worker_lifecycle::*;
#[cfg(feature = "gui")]
pub use worker_permission_grants::*;
#[cfg(feature = "gui")]
pub use worker_service_grant::*;
#[cfg(feature = "gui")]
pub use workers::*;
#[cfg(feature = "gui")]
pub use workspace::*;
#[cfg(feature = "gui")]
pub use workspace_capture::*;
#[cfg(feature = "gui")]
pub use workspace_permissions::*;

use crate::commands::error::SerializableError;
use crate::plugin::installer::InstallError;
use crate::plugin::manifest::ManifestError;
use crate::plugin::protocol::{ErrorTier, RpcError};
use crate::state::AppState;

mod command_codes {
    pub const REGISTRY_FAILED: &str = "PLUGIN_REGISTRY_FAILED";
}

fn rpc_error(error: RpcError) -> SerializableError {
    if error.retryable || matches!(error.tier, ErrorTier::Transient) {
        SerializableError::retryable(&error.code, &error.message)
    } else {
        SerializableError::new(&error.code, &error.message)
    }
}

pub(crate) fn registry_error(error: rusqlite::Error) -> SerializableError {
    use crate::plugin::registry_log::{log_registry_error, ops, UNKNOWN_PLUGIN_ID};
    log_registry_error(ops::REGISTRY, UNKNOWN_PLUGIN_ID, &error);
    SerializableError::retryable(
        command_codes::REGISTRY_FAILED,
        "plugin registry operation failed",
    )
}

fn map_manifest_error(error: ManifestError) -> SerializableError {
    use crate::plugin::codes;
    match error {
        ManifestError::InvalidJson(_)
        | ManifestError::InvalidField(_)
        | ManifestError::ReservedName(_) => {
            SerializableError::new(codes::PLUGIN_MANIFEST_INVALID, error.to_string())
        }
        ManifestError::HashMismatch(_) => {
            SerializableError::new(codes::PLUGIN_FILE_HASH_MISMATCH, error.to_string())
        }
        ManifestError::AppVersionUnsupported(_) => {
            SerializableError::new(codes::PLUGIN_APP_VERSION_UNSUPPORTED, error.to_string())
        }
        ManifestError::IconInvalid(message) => {
            SerializableError::new(codes::PLUGIN_ICON_INVALID, message)
        }
        ManifestError::I18nInvalid(message) => {
            SerializableError::new(codes::PLUGIN_I18N_INVALID, message)
        }
        ManifestError::TypeInvalid => {
            SerializableError::new(codes::PLUGIN_TYPE_INVALID, "plugin_type is invalid")
        }
        ManifestError::StarterImageInvalid(message) => {
            SerializableError::new(codes::PLUGIN_STARTER_IMAGE_INVALID, message)
        }
        ManifestError::ChatChipResourceInvalid(message) => {
            SerializableError::new(codes::PLUGIN_CHAT_CHIP_RESOURCE_INVALID, message)
        }
        ManifestError::ChatChipTooLarge(message) => {
            SerializableError::new(codes::PLUGIN_CHAT_CHIP_TOO_LARGE, message)
        }
        ManifestError::InvalidSignature => {
            SerializableError::new(codes::PLUGIN_SIGNATURE_INVALID, error.to_string())
        }
        ManifestError::UnsupportedPlatform => {
            SerializableError::new(codes::PLUGIN_PLATFORM_UNSUPPORTED, error.to_string())
        }
    }
}

fn map_install_error(error: InstallError) -> SerializableError {
    use crate::plugin::codes;
    match error {
        InstallError::Manifest(error) => map_manifest_error(error),
        InstallError::InvalidPackage => {
            SerializableError::new(codes::PLUGIN_PACKAGE_UNREADABLE, error.to_string())
        }
        InstallError::InvalidManifest => {
            SerializableError::new(codes::PLUGIN_MANIFEST_INVALID, error.to_string())
        }
        InstallError::PackageTooLarge => {
            SerializableError::new(codes::PLUGIN_PACKAGE_TOO_LARGE, error.to_string())
        }
        InstallError::PublisherChanged => {
            SerializableError::new(codes::PLUGIN_PUBLISHER_CHANGED, error.to_string())
        }
        InstallError::TrustedWorkerNotApproved => {
            SerializableError::new("PLUGIN_TRUSTED_WORKER_NOT_APPROVED", error.to_string())
        }
        other => SerializableError::new(codes::PLUGIN_INSTALL_FAILED, other.to_string()),
    }
}

/// 注册表被改动后广播给前端，`status` 以**回读注册表**为准而不是调用方的期望值，
/// 这样失败回滚（enable 半途失败退回 `disabled`）也能广播出真实状态。
///
/// 装完/启用后不广播，顶栏这类宿主贡献槽就只能等自己 30s 轮询才出现——用户会当成
/// "插件没生效，得重启"。`plugin_id` 已被卸载（连墓碑都没了）时按 `uninstalled` 报。
fn emit_registry_changed(state: &AppState, plugin_id: &str, code: Option<&str>) {
    let status = state
        .plugin_manager
        .registry()
        .get(plugin_id)
        .ok()
        .flatten()
        .map(|record| record.status)
        .unwrap_or_else(|| "uninstalled".to_owned());
    // 新对话示例卡：丢掉这个插件的动态卡缓存，前端收到事件重拉列表时宿主当场再去拉。
    crate::plugin::starter::provider::StarterCache::global().forget_plugin(plugin_id);
    state
        .plugin_manager
        .emit_lifecycle(crate::plugin::protocol::PluginLifecycleEvent {
            plugin_id: plugin_id.to_owned(),
            status,
            code: code.map(str::to_owned),
        });
}

async fn sync_plugin_skills(state: &AppState) -> Result<(), String> {
    let generation = *state.sidecar_generation.read().await;
    let Some(generation) = generation else {
        return Ok(());
    };
    crate::commands::skills::sidecar_pull::reload_sidecar_skills(generation).await?;
    crate::commands::skills::sidecar_pull::pull_sidecar_skills_to_db_strict(
        generation,
        &state.user_root(),
    )
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests;
