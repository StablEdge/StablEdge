//! 凭据文件的权限层（Windows）。与 C1 的 Unix 版 `file_perms` 导出同名同签名的五个函数，
//! `file_vault`、`file_atomic` 不用改；权限规则在 `security::private_acl`：
//!
//! - 建的时候就是私有的：目录和文件在 `CreateDirectoryW` / `CreateFileW(CREATE_NEW)` 里直接带上
//!   「属主本人、DACL 受保护、只给本人和 SYSTEM」的描述符，不是先建再收紧。
//! - **每次读之前**核对：目录按路径、文件按打开的句柄核对属主和 DACL，类型必须是真目录 / 普通
//!   文件（符号链接、目录联接不算）。不符就拒读（`PermissionDenied`，上层报 `NoStorageAccess`），
//!   **不自动修**。
//! - 不加密：管理员和 SYSTEM 仍能读。

use std::fs;
use std::io;
use std::path::Path;

use crate::security::private_acl::{self, check, create};

/// 错误文本的固定开头，日志和界面上按它认（与 Unix 版同一个）。
pub(crate) const INSECURE_CODE: &str = "CREDENTIAL_FILE_INSECURE";

/// 类型不对（符号链接、目录联接、该是目录却是文件……）：按不安全拒读。
fn wrong_kind(path: &Path) -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        format!(
            "{INSECURE_CODE}: {} is not a plain directory or regular file",
            path.display()
        ),
    )
}

/// 权限核对不过：带上固定开头再往上报，原因文本来自 `private_acl`。系统直接报的拒绝访问
/// （带 OS 错误码）原样往上报，归「不可写」而不是「不安全」。
fn insecure(error: io::Error) -> io::Error {
    if error.kind() != io::ErrorKind::PermissionDenied || error.raw_os_error().is_some() {
        return error;
    }
    io::Error::new(error.kind(), format!("{INSECURE_CODE}: {error}"))
}

/// 核对一个已有目录；不存在时报 `NotFound`（调用方当作没有条目）。不跟随符号链接和联接。
pub(crate) fn verify_dir(dir: &Path) -> io::Result<()> {
    let metadata = fs::symlink_metadata(dir)?;
    if !metadata.is_dir() {
        return Err(wrong_kind(dir));
    }
    check::verify_dir(dir).map_err(insecure)
}

/// 建目录（上层按默认权限补齐，本层带私有描述符）；已有目录只核对，权限不对时报错、不改它。
/// 建目录时的系统报错（如上层无权写）原样往上报，不当成「不安全」。
pub(crate) fn ensure_private_dir(dir: &Path) -> io::Result<()> {
    match fs::symlink_metadata(dir) {
        Ok(_) => return verify_dir(dir),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    create::create_private_dir(dir)?;
    verify_dir(dir)
}

/// 打开一个凭据文件来读：先拒掉符号链接，打开后对着句柄核对（核对和读用同一个句柄）。
pub(crate) fn open_for_read(path: &Path) -> io::Result<fs::File> {
    if !fs::symlink_metadata(path)?.is_file() {
        return Err(wrong_kind(path));
    }
    let file = private_acl::open_private_file(path).map_err(insecure)?;
    if !file.metadata()?.is_file() {
        return Err(wrong_kind(path));
    }
    Ok(file)
}

/// 新建一个只有本人和 SYSTEM 能访问的文件；已存在就失败，不复用别人放的文件。
pub(crate) fn create_private_file(path: &Path) -> io::Result<fs::File> {
    create::create_private_file(path)
}

/// Windows 不能对目录句柄做 fsync；改名由 NTFS 日志保证不留半个文件，这里什么都不做。
pub(crate) fn sync_dir(_dir: &Path) {}
