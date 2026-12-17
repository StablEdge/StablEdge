//! 图形版安装命令壳：读包后交给 [`super::install_core`]。

use super::install_core::{self, InstallChoice};
use crate::commands::error::CommandResult;
use crate::commands::scope_guard::account_write_guard;
use crate::plugin::{installer::PluginInstallGrantSelection, registry::PluginRecord};
use crate::state::{AccountScopeToken, AppState};
use std::path::PathBuf;
use tauri::State;

#[tauri::command]
#[specta::specta]
pub async fn plugin_install_preview(
    package_path: String,
) -> CommandResult<crate::plugin::manifest::PluginManifest> {
    let bytes = install_core::read_package(&PathBuf::from(package_path))?;
    install_core::preview(&bytes)
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_install(
    state: State<'_, AppState>,
    package_path: String,
    developer_mode: bool,
    granted_optional_permissions: Option<Vec<PluginInstallGrantSelection>>,
    approve_trusted_workers: Option<bool>,
    scope_token: AccountScopeToken,
) -> CommandResult<PluginRecord> {
    let _scope_guard = account_write_guard(&state, &scope_token, "plugin_install").await?;
    tracing::debug!(
        operation = "plugin_install",
        developer_mode,
        "plugin command"
    );
    let bytes = install_core::read_package(&PathBuf::from(package_path))?;
    let choice = InstallChoice {
        developer_mode,
        granted_optional_permissions,
        approve_trusted_workers: approve_trusted_workers.unwrap_or(false),
    };
    install_core::install(&state, bytes, choice).await
}
