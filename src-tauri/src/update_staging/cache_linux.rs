//! Linux：把下载好的 deb / rpm 写进应用缓存目录下的 `updates/`。
//!
//! 和 Windows 的 [`super::cache::store`] 共用目录锁和清理，不同的只有权限：目录 700、
//! 文件 600、独占创建。小程序要求包的属主是发起人，别的用户也不该读到、换掉这个文件。

use std::fs::{self, OpenOptions, Permissions};
use std::io::{self, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use super::cache::{lock_disk, sha256_hex_of, sweep};
use super::constants::PARTIAL_FILE_SUFFIX;
use super::linux_constants::{PACKAGE_FILE_MODE, STAGING_DIR_MODE};
use super::StagedPackage;

/// 清单里和这份包一起登记的东西。
pub(super) struct PackageMeta {
    pub(super) version: String,
    /// 清单里的签名字符串原文。
    pub(super) signature: String,
    pub(super) revision: Option<u32>,
}

/// 把验过签名的包写进目录，返回它的记录。目录里别的安装包先清掉。
pub(super) fn store_private(
    dir: &Path,
    file_name: &str,
    meta: PackageMeta,
    bytes: &[u8],
) -> io::Result<StagedPackage> {
    store_private_with(&mut lock_disk(), dir, file_name, meta, bytes)
}

/// [`store_private`] 的本体；`swept` 含义同 [`super::cache::store_with`]。
pub(super) fn store_private_with(
    swept: &mut bool,
    dir: &Path,
    file_name: &str,
    meta: PackageMeta,
    bytes: &[u8],
) -> io::Result<StagedPackage> {
    fs::create_dir_all(dir)?;
    fs::set_permissions(dir, Permissions::from_mode(STAGING_DIR_MODE))?;
    sweep(dir);
    *swept = true;
    let path = write_private(dir, file_name, bytes)?;
    Ok(StagedPackage {
        version: meta.version,
        path,
        sha256: sha256_hex_of(bytes),
        size_bytes: u64::try_from(bytes.len()).unwrap_or(u64::MAX),
        signature: Some(meta.signature),
        revision: meta.revision,
    })
}

/// 先写 `<文件名>.part`（独占创建，600），写完落盘再改名。上次留下的半截文件先删掉，
/// 不在已有的文件上接着写：那个文件的权限和属主不是这里定的。
fn write_private(dir: &Path, file_name: &str, bytes: &[u8]) -> io::Result<PathBuf> {
    let target = dir.join(file_name);
    let partial = dir.join(format!("{file_name}{PARTIAL_FILE_SUFFIX}"));
    if let Err(error) = fs::remove_file(&partial) {
        if error.kind() != io::ErrorKind::NotFound {
            return Err(error);
        }
    }
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(PACKAGE_FILE_MODE)
        .open(&partial)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&partial, &target)?;
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::update_exit_install::verify;

    const DEB_BYTES: &[u8] = b"!<arch>\ndebian-binary";
    const MODE_MASK: u32 = 0o777;

    fn meta(version: &str) -> PackageMeta {
        PackageMeta {
            version: version.to_owned(),
            signature: "c2lnbmF0dXJl".to_owned(),
            revision: Some(2),
        }
    }

    fn mode_of(path: &Path) -> u32 {
        fs::metadata(path).expect("metadata").permissions().mode() & MODE_MASK
    }

    #[test]
    fn stores_private_files_in_a_private_directory() {
        let root = tempfile::tempdir().expect("tempdir");
        let dir = root.path().join("updates");
        let mut swept = false;
        let package = store_private_with(
            &mut swept,
            &dir,
            "update-0.4.6.deb",
            meta("0.4.6"),
            DEB_BYTES,
        )
        .expect("store");
        assert!(swept);
        assert_eq!(package.path, dir.join("update-0.4.6.deb"));
        assert_eq!(package.signature.as_deref(), Some("c2lnbmF0dXJl"));
        assert_eq!(package.revision, Some(2));
        assert_eq!(package.size_bytes, 21);
        assert_eq!(mode_of(&dir), STAGING_DIR_MODE);
        assert_eq!(mode_of(&package.path), PACKAGE_FILE_MODE);
        assert_eq!(
            verify::file_matches(&package.path, &package.sha256).ok(),
            Some(true)
        );
    }

    #[test]
    fn replaces_old_packages_and_leftover_partials() {
        let root = tempfile::tempdir().expect("tempdir");
        let dir = root.path().join("updates");
        fs::create_dir_all(&dir).expect("dir");
        fs::write(dir.join("update-0.4.5.rpm"), b"old").expect("old");
        fs::write(dir.join("update-0.4.6.deb.part"), b"half").expect("partial");
        fs::write(dir.join("notes.txt"), b"keep").expect("unrelated");
        let mut swept = false;
        let package = store_private_with(
            &mut swept,
            &dir,
            "update-0.4.6.deb",
            meta("0.4.6"),
            DEB_BYTES,
        )
        .expect("store");
        assert!(!dir.join("update-0.4.5.rpm").exists());
        assert!(!dir.join("update-0.4.6.deb.part").exists());
        assert!(dir.join("notes.txt").exists());
        assert_eq!(fs::read(&package.path).expect("read"), DEB_BYTES);
    }
}
