//! 后台下载落盘的单元测试。查询和下载要连更新服务器，这里只测登记、安装交付和错误映射；
//! 缓存目录那一层（文件名、落盘、清理）的用例在 `cache_tests.rs`，共用这里的几个辅助函数。

use std::fs;
use std::path::Path;
use std::sync::atomic::AtomicBool;

use crate::commands::error::SerializableError;
use crate::update_exit_install::ExitInstallGate;

use super::cache;
use super::codes;
use super::{Flight, StagedPackage, StagedUpdate, StagingError, UpdateStaging};

pub(super) const VERSION: &str = "0.4.6";
pub(super) const OTHER_VERSION: &str = "0.4.7";
/// 以 `MZ` 开头，形状上是个可执行文件。
pub(super) const INSTALLER_BYTES: &[u8] = b"MZ fake installer payload";
const DETAIL: &str = "boom";

pub(super) fn file_name(version: &str) -> String {
    cache::installer_file_name(version).expect("valid version")
}

/// 每个用例自己的一份退出安装闸门，不碰进程里那份全局的。
pub(super) fn exit_gate() -> &'static ExitInstallGate {
    Box::leak(Box::new(ExitInstallGate::new()))
}

pub(super) fn store(swept: &mut bool, dir: &Path, version: &str) -> StagedPackage {
    cache::store_with(
        swept,
        dir,
        &file_name(version),
        version.to_owned(),
        INSTALLER_BYTES,
    )
    .expect("store installer")
}

#[test]
fn staged_record_can_be_replaced_and_cleared() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mut swept = false;
    let staging = UpdateStaging::new(exit_gate());
    assert_eq!(staging.staged(), None);

    let package = store(&mut swept, dir.path(), VERSION);
    staging.record_staged(package.clone());
    assert_eq!(staging.staged(), Some(package.clone()));

    staging.clear_staged();
    assert_eq!(staging.staged(), None);
    // 没有登记时再作废一次也无妨。
    staging.clear_staged();
    assert_eq!(staging.staged(), None);
    assert_eq!(
        StagedUpdate::from(package),
        StagedUpdate {
            version: VERSION.to_owned(),
            size_bytes: INSTALLER_BYTES.len() as u64,
        }
    );
}

#[test]
fn intact_staged_checks_version_and_file() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mut swept = false;
    let staging = UpdateStaging::new(exit_gate());
    let package = store(&mut swept, dir.path(), VERSION);
    staging.record_staged(package.clone());

    crate::runtime::block_on(async {
        // 同一版本再要一次：直接给已登记的那一份（`stage` 据此跳过下载）。
        assert_eq!(staging.intact_staged(VERSION).await, Some(package.clone()));
        assert_eq!(staging.intact_staged(VERSION).await, Some(package.clone()));

        // 版本对不上：不给，但已登记的那一份不受影响。
        assert_eq!(staging.intact_staged(OTHER_VERSION).await, None);
        assert_eq!(staging.staged(), Some(package.clone()));

        // 文件被改过：不给，登记作废。
        fs::write(&package.path, b"MZ tampered").expect("tamper");
        assert_eq!(staging.intact_staged(VERSION).await, None);
        assert_eq!(staging.staged(), None);
    });
}

#[test]
fn install_rejects_unknown_version_changed_file_and_missing_file() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mut swept = false;
    let staging = UpdateStaging::new(exit_gate());
    let rejected: Result<Option<StagedPackage>, StagingError> = Err(StagingError::NotStaged);

    crate::runtime::block_on(async {
        // 什么都没登记。
        assert_eq!(staging.claim_for_install(VERSION).await, rejected);

        // 版本和登记的不一致：拒绝，已登记的那一份不受影响。
        let package = store(&mut swept, dir.path(), VERSION);
        staging.record_staged(package.clone());
        assert_eq!(staging.claim_for_install(OTHER_VERSION).await, rejected);
        assert_eq!(staging.staged(), Some(package.clone()));

        // 文件对不上登记的哈希。
        fs::write(&package.path, b"MZ tampered").expect("tamper");
        assert_eq!(staging.claim_for_install(VERSION).await, rejected);
        assert_eq!(staging.staged(), None);

        // 文件不在了。
        let package = store(&mut swept, dir.path(), VERSION);
        staging.record_staged(package.clone());
        fs::remove_file(&package.path).expect("remove");
        assert_eq!(staging.claim_for_install(VERSION).await, rejected);
        assert_eq!(staging.staged(), None);
    });
}

#[test]
fn install_hands_the_package_out_only_once() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mut swept = false;
    let staging = UpdateStaging::new(exit_gate());
    let package = store(&mut swept, dir.path(), VERSION);
    staging.record_staged(package.clone());

    crate::runtime::block_on(async {
        assert_eq!(staging.claim_for_install(VERSION).await, Ok(Some(package)));
        // 第二次点击：安装包已经交出去了，不再给。
        assert_eq!(staging.claim_for_install(VERSION).await, Ok(None));
    });
}

#[test]
fn only_one_download_runs_at_a_time() {
    let flag = AtomicBool::new(false);

    let first = Flight::begin(&flag);
    assert!(first.is_some());
    assert!(Flight::begin(&flag).is_none());

    drop(first);
    assert!(Flight::begin(&flag).is_some());
}

#[test]
fn errors_map_to_registered_codes() {
    let cases = [
        (
            StagingError::NotConfigured,
            codes::UPDATE_STAGING_NOT_CONFIGURED,
            false,
        ),
        (
            StagingError::InProgress,
            codes::UPDATE_STAGING_IN_PROGRESS,
            true,
        ),
        (
            StagingError::NoUpdate,
            codes::UPDATE_STAGING_VERSION_UNAVAILABLE,
            false,
        ),
        (
            StagingError::VersionChanged {
                expected_version: VERSION.to_owned(),
                found_version: OTHER_VERSION.to_owned(),
            },
            codes::UPDATE_STAGING_VERSION_UNAVAILABLE,
            false,
        ),
        (
            StagingError::Download(DETAIL.to_owned()),
            codes::UPDATE_STAGING_DOWNLOAD_FAILED,
            true,
        ),
        (
            StagingError::UnsupportedPackage,
            codes::UPDATE_STAGING_PACKAGE_UNSUPPORTED,
            false,
        ),
        (
            StagingError::Write(DETAIL.to_owned()),
            codes::UPDATE_STAGING_WRITE_FAILED,
            true,
        ),
        (
            StagingError::NotStaged,
            codes::UPDATE_STAGED_NOT_FOUND,
            false,
        ),
        (
            StagingError::Launch(DETAIL.to_owned()),
            codes::UPDATE_STAGED_LAUNCH_FAILED,
            false,
        ),
    ];
    for (error, code, retryable) in cases {
        let mapped = SerializableError::from(error);
        assert_eq!(mapped.code, code);
        assert_eq!(mapped.retryable, retryable, "{code}");
    }
}
