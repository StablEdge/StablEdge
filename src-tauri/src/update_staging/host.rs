//! 更新命令在各平台上走哪条路。命令层只调这里，不自己分平台。
//!
//! - Linux：检查、下载、安装全在宿主，安装交给更新安装小程序（`*_linux.rs`）。
//! - 其它平台：原样转给原来的实现（[`UpdateStaging::stage`] / `install_staged`），
//!   多出来的修订号参数不用；`updates_check`、`updates_package_identity` 只在 Linux 上有内容。

use serde::Serialize;
use specta::Type;
use tauri::AppHandle;

#[cfg(target_os = "linux")]
use super::check_linux::find_update;
#[cfg(target_os = "linux")]
use super::fetch;
use super::{StagedPackage, StagingError, STAGING};
#[cfg(target_os = "linux")]
use crate::package_identity::detect_kind;
// 包身份两种宿主都要（纯终端宿主的更新策略请求也报），实现在 `crate::package_identity`。
pub(crate) use crate::package_identity::{package_identity, PackageIdentity};

/// 宿主查到的新版本（Linux 的 `updates_check`）。别的平台只用到它的类型。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HostUpdateInfo {
    pub version: String,
    pub current_version: String,
    /// 清单里的修订号；清单没带时为 `None`。下载、安装时原样传回，宿主据此核对是不是同一份包。
    pub revision: Option<u32>,
    pub notes: Option<String>,
}

/// 后台下载并落盘。Linux 不用界面传的 `target`：包类型由宿主自己认。
#[cfg(target_os = "linux")]
pub(crate) async fn stage_on_host(
    app: &AppHandle,
    expected_version: &str,
    _target: &str,
    expected_revision: Option<u32>,
) -> Result<StagedPackage, StagingError> {
    STAGING
        .stage_linux(app, expected_version, expected_revision)
        .await
}

#[cfg(not(target_os = "linux"))]
pub(crate) async fn stage_on_host(
    app: &AppHandle,
    expected_version: &str,
    target: &str,
    _expected_revision: Option<u32>,
) -> Result<StagedPackage, StagingError> {
    STAGING.stage(app, expected_version, target).await
}

/// 当前已就绪的安装包。Linux 上给了 `revision` 时只认这个修订号的那一份。
#[cfg(target_os = "linux")]
pub(crate) fn staged_on_host(revision: Option<u32>) -> Option<StagedPackage> {
    STAGING
        .staged()
        .filter(|package| revision.is_none() || package.revision == revision)
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn staged_on_host(_revision: Option<u32>) -> Option<StagedPackage> {
    STAGING.staged()
}

/// 「重启并更新」。
#[cfg(target_os = "linux")]
pub(crate) async fn install_on_host(
    app: &AppHandle,
    version: &str,
    revision: Option<u32>,
) -> Result<(), StagingError> {
    STAGING.install_linux(app, version, revision).await
}

#[cfg(not(target_os = "linux"))]
pub(crate) async fn install_on_host(
    app: &AppHandle,
    version: &str,
    _revision: Option<u32>,
) -> Result<(), StagingError> {
    STAGING.install_staged(app, version).await
}

/// 宿主自己查更新（Linux）。没有新版本时为 `None`。
#[cfg(target_os = "linux")]
pub(crate) async fn check_on_host(app: &AppHandle) -> Result<Option<HostUpdateInfo>, StagingError> {
    if !fetch::updater_configured(app) {
        return Err(StagingError::NotConfigured);
    }
    let found = find_update(app, detect_kind()).await?;
    Ok(found.map(|found| HostUpdateInfo {
        version: found.update.version,
        current_version: found.update.current_version,
        revision: found.revision,
        notes: found.update.body,
    }))
}

/// 别的平台由界面直接用更新插件查，这条命令不支持。
#[cfg(not(target_os = "linux"))]
pub(crate) async fn check_on_host(
    _app: &AppHandle,
) -> Result<Option<HostUpdateInfo>, StagingError> {
    Err(StagingError::UnsupportedPackage)
}
