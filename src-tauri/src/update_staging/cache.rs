//! 安装包在磁盘上的位置、写入、核对与清理。
//!
//! 目录是应用缓存目录下的 `updates/`（Windows 上是 `%LOCALAPPDATA%\<应用标识>\updates\`），
//! 各渠道各一份。里面最多留一个安装包：落盘新包之前先清掉旧的。
//!
//! 认 exe、写安装包只服务 Windows 的落盘；Linux 用 `cache_linux` 写（目录权限不同），这几样不编，
//! 测试里仍编（各平台共用的落盘、闸门测试拿它们造安装包）。

use std::fs;
#[cfg(any(not(target_os = "linux"), test))]
use std::fs::File;
#[cfg(any(not(target_os = "linux"), test))]
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use sha2::{Digest, Sha256};

#[cfg(any(not(target_os = "linux"), test))]
use super::constants::EXECUTABLE_MAGIC;
use super::constants::{
    INSTALLER_FILE_PREFIX, INSTALLER_FILE_SUFFIX, LOG_TARGET, PARTIAL_FILE_SUFFIX,
    PLATFORM_PACKAGE_SUFFIXES, STAGING_CACHE_DIR_MISSING, STAGING_DIR, VERSION_PUNCTUATION,
};
#[cfg(any(not(target_os = "linux"), test))]
use super::StagedPackage;
use crate::update_exit_install::verify;

/// 目录里的删改串行做。里面的值记本进程是否已经清过目录：落盘和启动清理谁先到谁清，
/// 启动清理绝不会排在一次落盘之后，否则会把刚写好的安装包删掉。
static DISK: Mutex<bool> = Mutex::new(false);

pub(super) fn lock_disk() -> MutexGuard<'static, bool> {
    DISK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 应用缓存目录下的 `updates/`，经宿主上下文取；上下文未注册或取不到缓存目录时返回错误。
pub(super) fn staging_dir() -> Result<PathBuf, String> {
    crate::host::context()?
        .paths()
        .app_cache_dir()
        .map(|dir| dir.join(STAGING_DIR))
        .ok_or_else(|| STAGING_CACHE_DIR_MISSING.to_string())
}

/// 这个版本的安装包文件名；版本号里有不该出现在文件名里的字符时返回 `None`。
pub(super) fn installer_file_name(version: &str) -> Option<String> {
    let safe = !version.is_empty()
        && version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || VERSION_PUNCTUATION.contains(&c));
    safe.then(|| format!("{INSTALLER_FILE_PREFIX}{version}{INSTALLER_FILE_SUFFIX}"))
}

#[cfg(any(not(target_os = "linux"), test))]
pub(super) fn is_installer(bytes: &[u8]) -> bool {
    bytes.starts_with(&EXECUTABLE_MAGIC)
}

/// 内存里一段字节的 SHA-256，小写十六进制。
pub(super) fn sha256_hex_of(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// 文件是否还是落盘时的那一份；读不出来也算不是。
/// 算文件哈希的代码和退出时静默安装共用一份（`update_exit_install::verify`）。
pub(super) fn file_matches(path: &Path, expected_sha256: &str) -> bool {
    verify::file_matches(path, expected_sha256).unwrap_or(false)
}

/// 把验过签名的安装包写进目录，返回它的记录。目录里别的安装包先清掉。
#[cfg(not(target_os = "linux"))]
pub(super) fn store(
    dir: &Path,
    file_name: &str,
    version: String,
    bytes: &[u8],
) -> io::Result<StagedPackage> {
    store_with(&mut lock_disk(), dir, file_name, version, bytes)
}

/// `store` 的本体；`swept` 是「本进程是否已经清过目录」，调用期间由调用方独占。
#[cfg(any(not(target_os = "linux"), test))]
pub(super) fn store_with(
    swept: &mut bool,
    dir: &Path,
    file_name: &str,
    version: String,
    bytes: &[u8],
) -> io::Result<StagedPackage> {
    fs::create_dir_all(dir)?;
    sweep(dir);
    *swept = true;
    let path = write_installer(dir, file_name, bytes)?;
    Ok(StagedPackage {
        version,
        path,
        sha256: sha256_hex_of(bytes),
        size_bytes: u64::try_from(bytes.len()).unwrap_or(u64::MAX),
        #[cfg(target_os = "linux")]
        signature: None,
        #[cfg(target_os = "linux")]
        revision: None,
    })
}

/// 启动时清掉上个进程留下的安装包。本进程已经落过盘或清过一次时什么都不做。
pub(super) fn sweep_leftovers(dir: &Path) {
    sweep_leftovers_with(&mut lock_disk(), dir);
}

/// [`sweep_leftovers`] 的本体；`swept` 含义同 `store_with`。
pub(super) fn sweep_leftovers_with(swept: &mut bool, dir: &Path) {
    if *swept {
        return;
    }
    *swept = true;
    sweep(dir);
}

#[cfg(any(not(target_os = "linux"), test))]
fn write_installer(dir: &Path, file_name: &str, bytes: &[u8]) -> io::Result<PathBuf> {
    let target = dir.join(file_name);
    let partial = dir.join(format!("{file_name}{PARTIAL_FILE_SUFFIX}"));
    let mut file = File::create(&partial)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&partial, &target)?;
    Ok(target)
}

/// 删掉目录里本模块写的文件（安装包和写了一半的文件）。删不掉的只记日志：
/// 多半是那个安装包正在运行，下次再清。
pub(super) fn sweep(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            continue;
        };
        if !is_staging_file(name) {
            continue;
        }
        if let Err(error) = fs::remove_file(entry.path()) {
            tracing::debug!(
                target: LOG_TARGET,
                file = name,
                %error,
                "stale update package not removed"
            );
        }
    }
}

pub(super) fn is_staging_file(name: &str) -> bool {
    name.starts_with(INSTALLER_FILE_PREFIX)
        && (name.ends_with(INSTALLER_FILE_SUFFIX)
            || name.ends_with(PARTIAL_FILE_SUFFIX)
            || PLATFORM_PACKAGE_SUFFIXES
                .iter()
                .any(|suffix| name.ends_with(suffix)))
}
