//! Windows 上「只靠文件权限」保存凭据用的权限工具：目录和文件一建出来就只给当前用户和
//! SYSTEM（属主是当前用户，DACL 受保护、不继承），读之前核对，不符就拒绝、不自动修。
//! 相当于 Unix 上的 0700 目录 / 0600 文件，规则照 Win32-OpenSSH 对私钥文件的要求。
//!
//! 只管权限，不加密：管理员和 SYSTEM 仍能读，备份工具也会照原样带走。
//! 使用方：`security::keyring::backend::file_perms_windows`（无凭据集会话里文件凭据库的权限层）。

pub(crate) mod check;
pub(crate) mod create;
mod descriptor;

#[cfg(test)]
mod check_tests;
#[cfg(test)]
mod create_tests;

use std::fs::File;
use std::io;
use std::iter::once;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;

use check::verify_file;

/// 打开一个已有的凭据文件并按句柄核对权限；核对不过就不返回句柄，调用方读不到内容。
pub(crate) fn open_private_file(path: &Path) -> io::Result<File> {
    let file = File::open(path)?;
    verify_file(&file)?;
    Ok(file)
}

/// 路径转成以 NUL 结尾的 UTF-16，给 W 版 API 用。
fn wide_path(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain(once(0)).collect()
}
