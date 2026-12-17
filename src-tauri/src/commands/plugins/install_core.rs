//! 插件包预览与安装的实现（从 `install.rs` 搬出，不带 tauri 类型）。
//!
//! 图形版命令（`install.rs`）和终端桥（`tui_bridge/manage/connect`）都调这里。读包的路径校验各管各的：
//! 图形版用 [`read_package`]（文件对话框选来的路径），终端桥另做更严的本机路径校验后把字节交进来。

use super::{map_install_error, map_manifest_error, registry_error};
use crate::commands::error::{CommandResult, SerializableError};
use crate::plugin::{
    codes::{PLUGIN_INSTALL_FAILED, PLUGIN_PACKAGE_TOO_LARGE},
    constants::MAX_PACKAGE_BYTES,
    installer::{self, InstallSource, PluginInstallGrantSelection},
    manifest::{PluginCredentialManifest, PluginManifest},
    registry::PluginRecord,
    trust::PluginInstallAttribution,
};
use crate::state::AppState;
use std::path::Path;

const PACKAGE_TOO_LARGE_MESSAGE: &str = "plugin package exceeds the size limit";
const NOT_REGISTERED_MESSAGE: &str = "plugin was not registered after installation";
const UNSIGNED_DISABLED_MESSAGE: &str = "unsigned plugin installation is disabled in settings";

/// 安装时用户在确认页上做的选择。
pub(crate) struct InstallChoice {
    /// 按开发者来源安装（不当官方包）。
    pub developer_mode: bool,
    /// 勾选授予的可选权限；`None` 同图形版「没给这一项」。
    pub granted_optional_permissions: Option<Vec<PluginInstallGrantSelection>>,
    /// 用户确认放行声明了 trusted 的 Worker。
    pub approve_trusted_workers: bool,
}

/// 升级时凭据声明的绑定（类型、Worker、来源、注入、OAuth）变了：旧凭据要删掉，标签变了不算。
pub(crate) fn credential_binding_changed(
    previous: &PluginCredentialManifest,
    current: Option<&PluginCredentialManifest>,
) -> bool {
    current.is_none_or(|current| {
        current.kind != previous.kind
            || current.worker != previous.worker
            || current.allowed_origins != previous.allowed_origins
            || current.injection != previous.injection
            || current.oauth2 != previous.oauth2
    })
}

pub(crate) fn package_unreadable(message: impl Into<String>) -> SerializableError {
    SerializableError::new(crate::plugin::codes::PLUGIN_PACKAGE_UNREADABLE, message)
}

pub(crate) fn package_too_large() -> SerializableError {
    SerializableError::new(PLUGIN_PACKAGE_TOO_LARGE, PACKAGE_TOO_LARGE_MESSAGE)
}

/// 图形版读包：路径来自文件对话框，跟随系统的路径解析。
pub(crate) fn read_package(path: &Path) -> Result<Vec<u8>, SerializableError> {
    let metadata = path
        .metadata()
        .map_err(|error| package_unreadable(error.to_string()))?;
    if !metadata.is_file() {
        return Err(package_unreadable("plugin package path is not a file"));
    }
    if metadata.len() > MAX_PACKAGE_BYTES {
        return Err(package_too_large());
    }
    std::fs::read(path).map_err(|error| package_unreadable(error.to_string()))
}

/// 解出清单并检查和本机版本兼容（不落盘、不验签）。
pub(crate) fn preview(bytes: &[u8]) -> CommandResult<PluginManifest> {
    let manifest = installer::manifest_from_zip(bytes).map_err(map_install_error)?;
    manifest
        .ensure_app_compatible(env!("CARGO_PKG_VERSION"))
        .map_err(map_manifest_error)?;
    Ok(manifest)
}

/// 包带的签名是不是内置官方公钥签的；没签名的当然不是。
pub(crate) fn is_official(manifest: &PluginManifest) -> bool {
    manifest.signature.is_some()
        && manifest
            .verify_signature(&installer::official_publisher_key())
            .is_ok()
}

/// 已装版本的凭据声明（没装过为空）：升级时据此算出要删的凭据。
pub(crate) fn installed_credentials(
    state: &AppState,
    plugin_id: &str,
) -> CommandResult<Vec<PluginCredentialManifest>> {
    Ok(state
        .plugin_manager
        .registry()
        .get(plugin_id)
        .map_err(registry_error)?
        .map(|record| record.manifest.credentials)
        .unwrap_or_default())
}

/// 装包：校验签名开关 → 解包落盘注册 → 停旧 Worker、同步技能 → 删掉绑定变了的旧凭据 → 广播。
pub(crate) async fn install(
    state: &AppState,
    bytes: Vec<u8>,
    choice: InstallChoice,
) -> CommandResult<PluginRecord> {
    let parsed = installer::manifest_from_zip(&bytes).map_err(map_install_error)?;
    let previous_credentials = installed_credentials(state, &parsed.plugin_id)?;
    let is_unsigned = parsed.signature.is_none();
    if is_unsigned && !state.user_config.read().await.allow_unsigned_plugins {
        return Err(SerializableError::new(
            crate::plugin::codes::PLUGIN_UNSIGNED_INSTALL_DISABLED,
            UNSIGNED_DISABLED_MESSAGE,
        ));
    }
    // 插件安装不再依赖设备侧“发布者公钥信任库”。官方签名仍按内置官方公钥
    // 验证；其余由用户主动选择安装的包按用户批准来源处理，不要求额外公钥文件。
    let source = if choice.developer_mode || !is_official(&parsed) {
        InstallSource::Developer
    } else {
        InstallSource::Official
    };
    let attribution =
        PluginInstallAttribution::new(state.user_id().to_owned(), state.auth.device_id());
    // 解包、落盘和注册表事务都是阻塞 IO，事务还可能在 busy_timeout 里等写锁，不能占着 async 线程。
    let registry = state.plugin_manager.registry().clone();
    let (plugin_dir, data_dir) = (state.plugin_dir(), state.plugin_data_dir());
    let skills_dir = state.skills_dir();
    let InstallChoice {
        granted_optional_permissions,
        approve_trusted_workers,
        ..
    } = choice;
    let manifest = crate::runtime::spawn_blocking(move || {
        installer::install_zip_attributed(
            &registry,
            &plugin_dir,
            &data_dir,
            &skills_dir,
            &bytes,
            source,
            &attribution,
            granted_optional_permissions.as_deref(),
            approve_trusted_workers,
        )
    })
    .await
    .map_err(|error| SerializableError::internal(PLUGIN_INSTALL_FAILED, error))?
    .map_err(map_install_error)?;
    after_install(state, &manifest, &previous_credentials).await
}

async fn after_install(
    state: &AppState,
    manifest: &PluginManifest,
    previous_credentials: &[PluginCredentialManifest],
) -> CommandResult<PluginRecord> {
    let manifest_value = serde_json::to_value(manifest)
        .map_err(|error| SerializableError::internal(PLUGIN_INSTALL_FAILED, error))?;
    let blockers = crate::plugin_worker::resolver::resolve_manifest_services(
        &state.user_root(),
        &manifest_value,
    )
    .map_err(|error| SerializableError::new("PLUGIN_SERVICE_RESOLUTION_FAILED", error))?;
    if !blockers.is_empty() {
        tracing::warn!(
            plugin_id = %manifest.plugin_id,
            missing_services = ?blockers,
            "plugin installed with unresolved required services"
        );
    }
    crate::plugin::window::cleanup::close_for_plugin(&manifest.plugin_id);
    state.plugin_workspace.revoke_plugin(&manifest.plugin_id);
    state
        .worker_broker
        .stop_plugin_workers_after_install(&manifest.plugin_id)
        .await;
    if let Err(error) = super::sync_plugin_skills(state).await {
        tracing::warn!(
            plugin_id = %manifest.plugin_id,
            message = %error,
            "plugin skill reload after install will be retried"
        );
    }
    let record = state
        .plugin_manager
        .registry()
        .get(&manifest.plugin_id)
        .map_err(registry_error)?
        .ok_or_else(|| SerializableError::new(PLUGIN_INSTALL_FAILED, NOT_REGISTERED_MESSAGE))?;
    drop_rebound_credentials(state, &record, previous_credentials);
    super::emit_registry_changed(state, &manifest.plugin_id, None);
    Ok(record)
}

/// 升级后绑定变了（或声明被删掉）的旧凭据：密钥、OAuth 会话、client secret 都删。删不掉只记日志。
fn drop_rebound_credentials(
    state: &AppState,
    record: &PluginRecord,
    previous_credentials: &[PluginCredentialManifest],
) {
    let current: std::collections::HashMap<&str, &PluginCredentialManifest> = record
        .manifest
        .credentials
        .iter()
        .map(|credential| (credential.id.as_str(), credential))
        .collect();
    let scope = state.account_scope_snapshot();
    for removed in previous_credentials.iter().filter(|credential| {
        credential_binding_changed(credential, current.get(credential.id.as_str()).copied())
    }) {
        if let Err(error) =
            state
                .keyring
                .delete_v2_plugin_secret(&scope, &record.plugin_id, &removed.id)
        {
            tracing::warn!(
                plugin_id = %record.plugin_id,
                credential_id = %removed.id,
                %error,
                "failed to delete credential removed by plugin upgrade"
            );
        }
        let _ = state
            .plugin_oauth
            .disconnect(&scope, &record.plugin_id, &removed.id);
        let _ = state
            .plugin_oauth
            .delete_client_secret(&scope, &record.plugin_id, &removed.id);
    }
}

#[cfg(test)]
#[path = "install_core_tests.rs"]
mod tests;
