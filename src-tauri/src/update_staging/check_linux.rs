//! Linux：向更新服务器查有没有新版本，和下载安装包。
//!
//! 查询和下载都走更新插件的 Rust 接口，下载时插件按清单里的签名验过，拿到的字节就是验过的。
//! 插件自己的安装（`Update::install`）这条路上一次都不调，安装只交给更新安装小程序（`install_linux.rs`）。
//!
//! 清单地址原样用打包写进配置的那一个（`…/manifest/linux-{{bundle_type}}/{{arch}}/{{current_version}}?revision=N`）：
//! `{{bundle_type}}` 由插件按程序里的包类型换成 `deb` / `rpm`（认不出是 `unknown`，服务端答 204），
//! 修订号在地址里。这里不改地址、不加修订号请求头：头和地址里的值不一致时服务端答 400，不发就不会不一致。
//!
//! `target` 要设成包身份的通道（`linux-deb` / `linux-rpm`）：静态清单（Me 的 GitHub `latest.json`）
//! 按这个键取包；不设时插件找的是 `linux-x86_64-deb`、`linux-x86_64`，Me 的清单里没有这两个键，
//! 每次检查都报找不到平台。DAB 回的是单个平台的动态清单，不看这个键；地址里也没有 `{{target}}`，
//! 真有的话换出来也是同一个值（通道就是 `linux-` 加包类型）。
//!
//! 下载只有 [`fetch_package`] 一个入口：以后换成宿主自己的流式下载（续传、边下边验），只改它。

use tauri::AppHandle;
use tauri_plugin_updater::{Update, UpdaterExt};

use super::constants::{CHECK_TIMEOUT, DOWNLOAD_TIMEOUT, LOG_TARGET};
use super::error::StagingError;
use super::fetch::download_error;
use super::linux_package::{
    compare_package_versions, effective_revision, is_newer, manifest_revision,
    split_package_version, ManifestRevision,
};
use crate::package_identity::{local_revision, PackageKind};

/// 查到的新版本：插件的句柄（下载要用），和清单里的修订号（清单没带时为 `None`）。
pub(super) struct FoundUpdate {
    pub(super) update: Update,
    pub(super) revision: Option<u32>,
}

/// 查本机这种包有没有新版本。版本更高的算；版本相同而修订号更高的也算（补丁只升修订号）。
/// 服务端答 204 时插件直接给 `None`，按「已是最新」处理。认不出包类型时不发请求。
pub(super) async fn find_update(
    app: &AppHandle,
    kind: PackageKind,
) -> Result<Option<FoundUpdate>, StagingError> {
    if !kind.supports_install() {
        return Ok(None);
    }
    let local = kind.reported_revision(local_revision());
    // 插件默认只认版本更高的；版本相同、修订号更高的也要拿回来，交给下面的判断。
    // 清单版本写成 `0.4.6-1` 时 semver 会把它排在 `0.4.6` 前面，先去掉修订号后缀再比。
    let updater = app
        .updater_builder()
        .target(kind.target())
        .timeout(CHECK_TIMEOUT)
        .version_comparator(|current, release| {
            split_package_version(&release.version).0 >= split_package_version(&current).0
        })
        .build()
        .map_err(download_error)?;
    let Some(update) = updater.check().await.map_err(download_error)? else {
        return Ok(None);
    };
    let (ordering, suffix) = compare_package_versions(&update.version, &update.current_version);
    let remote = effective_revision(manifest_revision(&update.raw_json), suffix);
    if remote == ManifestRevision::Invalid {
        tracing::warn!(
            target: LOG_TARGET,
            version = %update.version,
            "update manifest carries an invalid package revision"
        );
    }
    if !is_newer(ordering, remote, local) {
        return Ok(None);
    }
    Ok(Some(FoundUpdate {
        revision: remote.value(),
        update,
    }))
}

/// 下载并验签，返回安装包字节。下载的唯一入口。
pub(super) async fn fetch_package(mut update: Update) -> Result<Vec<u8>, StagingError> {
    // 查询用短时限，整包下载要换成长时限。
    update.timeout = Some(DOWNLOAD_TIMEOUT);
    update
        .download(|_chunk_len, _content_len| {}, || {})
        .await
        .map_err(download_error)
}
