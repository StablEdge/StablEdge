//! Linux：后台下载 deb / rpm 并落盘（应用内更新第一档在 Linux 上的那一半）。
//!
//! 和 Windows 的 [`UpdateStaging::stage`] 同一套登记（`record_staged` / `clear_staged`）、
//! 同一个「下载中」标记和「已启动」标记，不同的是：包类型由宿主自己认（不用界面传的通道），
//! 版本之外还要对上修订号，落盘的文件只有当前用户能读写，登记里多存一份签名给小程序再验。

use std::path::Path;
use std::sync::atomic::Ordering;

use tauri::AppHandle;

use super::cache_linux::{store_private, PackageMeta};
use super::check_linux::{fetch_package, find_update};
use super::linux_constants::HELPER_PATH;
use super::linux_package::package_file_name;
use super::{cache, fetch, run_blocking, Flight, StagedPackage, StagingError, UpdateStaging};
use crate::package_identity::detect_kind;

/// 这个构建带没带更新安装小程序。没开更新的包和开发构建都不带。
pub(super) fn helper_present() -> bool {
    Path::new(HELPER_PATH).is_file()
}

/// 版本加修订号，写进「版本对不上」的错误信息里。
fn describe(version: &str, revision: Option<u32>) -> String {
    match revision {
        Some(revision) => format!("{version} (revision {revision})"),
        None => version.to_owned(),
    }
}

impl UpdateStaging {
    /// 后台下载 `expected_version`（修订号 `expected_revision`，不传表示不核对）的安装包并落盘。
    /// 这一版已经就绪且文件没变时直接返回。
    pub(crate) async fn stage_linux(
        &self,
        app: &AppHandle,
        expected_version: &str,
        expected_revision: Option<u32>,
    ) -> Result<StagedPackage, StagingError> {
        if !fetch::updater_configured(app) {
            return Err(StagingError::NotConfigured);
        }
        if self.launched.load(Ordering::SeqCst) {
            return Err(StagingError::InProgress);
        }
        let kind = detect_kind();
        if !kind.supports_install() {
            return Err(StagingError::UnsupportedPackage);
        }
        if !helper_present() {
            return Err(StagingError::HelperMissing);
        }
        let file_name = package_file_name(expected_version, kind).ok_or(StagingError::NoUpdate)?;
        if let Some(package) = self
            .intact_staged_revision(expected_version, expected_revision)
            .await
        {
            return Ok(package);
        }
        let _flight = Flight::begin(&self.downloading).ok_or(StagingError::InProgress)?;

        let found = find_update(app, kind)
            .await?
            .ok_or(StagingError::NoUpdate)?;
        let revision_matches = expected_revision.is_none() || found.revision == expected_revision;
        if found.update.version != expected_version || !revision_matches {
            return Err(StagingError::VersionChanged {
                expected_version: describe(expected_version, expected_revision),
                found_version: describe(&found.update.version, found.revision),
            });
        }
        let meta = PackageMeta {
            version: expected_version.to_owned(),
            signature: found.update.signature.clone(),
            revision: found.revision,
        };
        let bytes = fetch_package(found.update).await?;
        if !kind.matches(&bytes) {
            return Err(StagingError::UnsupportedPackage);
        }
        let dir = cache::staging_dir().map_err(StagingError::Write)?;
        // 下载期间用户可能已经点了「重启并更新」：小程序正拿着那个文件，不能再动目录。
        if self.launched.load(Ordering::SeqCst) {
            return Err(StagingError::InProgress);
        }
        // 落盘会清掉目录里的旧安装包，所以先让旧登记作废。
        self.clear_staged();
        let package = run_blocking(move || {
            store_private(&dir, &file_name, meta, &bytes)
                .map_err(|error| StagingError::Write(error.to_string()))
        })
        .await?;
        self.record_staged(package.clone());
        Ok(package)
    }

    /// 已登记的 `version` 安装包，文件没变，且修订号对得上（`revision` 不传时不核对）。
    /// 版本对得上而修订号不同：同一版本重新出过包，旧的作废。
    pub(super) async fn intact_staged_revision(
        &self,
        version: &str,
        revision: Option<u32>,
    ) -> Option<StagedPackage> {
        let package = self.intact_staged(version).await?;
        if revision.is_none() || package.revision == revision {
            return Some(package);
        }
        self.clear_staged();
        None
    }
}
