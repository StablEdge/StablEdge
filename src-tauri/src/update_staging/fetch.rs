//! 向更新服务器要安装包：查询、下载、验签都交给更新插件。
//!
//! 走插件的 Rust 接口而不是界面那边的 JS 接口：JS 接口下载到的字节挂在 WebView 的资源表里，
//! 宿主拿不到，也就没法落盘。验签在插件的 `Update::download` 里做，拿到字节就是验过的。

#[cfg(feature = "gui")]
use tauri::AppHandle;
#[cfg(all(feature = "gui", not(target_os = "linux")))]
use tauri_plugin_updater::UpdaterExt;

// 下面几项走更新插件（只在图形版里注册），只在图形版里编；Linux 的查询下载另走 `check_linux`。
#[cfg(feature = "gui")]
use super::constants::UPDATER_PLUGIN_KEY;
#[cfg(all(feature = "gui", not(target_os = "linux")))]
use super::constants::{CHECK_TIMEOUT, DOWNLOAD_TIMEOUT};
#[cfg(feature = "gui")]
use super::error::StagingError;

/// 这个构建有没有配置更新通道。没配置时更新插件不注册，取它的构造器会 panic，必须先判断。
#[cfg(feature = "gui")]
pub(super) fn updater_configured(app: &AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get(UPDATER_PLUGIN_KEY)
        .is_some_and(|config| !config.is_null())
}

/// 确认 `expected_version` 仍是更新服务器给出的版本，下载并验签，返回安装包字节。
///
/// `target` 必须设：清单地址是 `…/manifest/{{target}}/…`，不设时插件填默认的系统名
/// （`windows`），更新服务器认不出来。值和界面 `check()` 用的是同一个。
/// Linux 的查询下载在 `check_linux`（要带修订号和包类型），不编这一份。
#[cfg(all(feature = "gui", not(target_os = "linux")))]
pub(super) async fn download_verified(
    app: &AppHandle,
    expected_version: &str,
    target: &str,
) -> Result<Vec<u8>, StagingError> {
    let updater = app
        .updater_builder()
        .target(target)
        .timeout(CHECK_TIMEOUT)
        .build()
        .map_err(download_error)?;
    let Some(mut update) = updater.check().await.map_err(download_error)? else {
        return Err(StagingError::NoUpdate);
    };
    if update.version != expected_version {
        return Err(StagingError::VersionChanged {
            expected_version: expected_version.to_owned(),
            found_version: update.version,
        });
    }
    // 查询用短时限，整包下载要换成长时限。
    update.timeout = Some(DOWNLOAD_TIMEOUT);
    update
        .download(|_chunk_len, _content_len| {}, || {})
        .await
        .map_err(download_error)
}

#[cfg(feature = "gui")]
pub(super) fn download_error(error: tauri_plugin_updater::Error) -> StagingError {
    StagingError::Download(error.to_string())
}
