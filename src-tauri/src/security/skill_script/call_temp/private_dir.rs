//! 只有属主能进的目录：建、把已有的收回到只有属主、删（脚本把子目录的权限改坏了也删得掉）。
//!
//! 权限位只有 Unix 上有。其他平台正式路径用系统临时目录，这里的私有目录只在单元测试里出现。
//!
//! **删目录时脚本可能还在跑**（调用被取消或超时时，沙箱里的进程比外层 bwrap 晚一点才没），它还能
//! 改这棵树。所以删的这一路不能把树里的路径交给会跟符号链接的调用：标准库的 `remove_dir_all` 按
//! 描述符走、不跟链接；加回属主权限的那一段见 owner_access.rs。往这里加东西时别按「脚本已经没了」来写。

use std::io;
use std::path::{Path, PathBuf};

#[cfg(target_os = "linux")]
use super::owner_access::restore_owner_access;

#[cfg(unix)]
pub(super) const PRIVATE_DIR_MODE: u32 = 0o700;

/// 建好基目录（已存在时把权限收回到只有属主），返回解析掉符号链接的路径：沙箱按真实路径绑定。
pub(super) fn prepare_base(base: &Path) -> io::Result<PathBuf> {
    if let Some(parent) = base.parent() {
        std::fs::create_dir_all(parent)?;
    }
    match make_private_dir(base) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            if !std::fs::metadata(base)?.is_dir() {
                return Err(error);
            }
            restrict_to_owner(base)?;
        }
        Err(error) => return Err(error),
    }
    base.canonicalize()
}

pub(super) fn remove_tree(path: &Path) -> io::Result<()> {
    match std::fs::remove_dir_all(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(_) => {
            // 脚本可以把自己建的子目录改成属主也进不去、写不了，那样删不掉：把属主权限加回去再删一次
            // （只在 Linux 上做，私有的调用目录只有 Linux 的正式路径在用）。
            restore_owner_access(path);
            std::fs::remove_dir_all(path)
        }
    }
}

#[cfg(unix)]
pub(super) fn make_private_dir(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    std::fs::DirBuilder::new()
        .mode(PRIVATE_DIR_MODE)
        .create(path)
}

#[cfg(unix)]
fn restrict_to_owner(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(PRIVATE_DIR_MODE))
}

#[cfg(not(target_os = "linux"))]
fn restore_owner_access(_root: &Path) {}

#[cfg(not(unix))]
pub(super) fn make_private_dir(path: &Path) -> io::Result<()> {
    std::fs::create_dir(path)
}

#[cfg(not(unix))]
fn restrict_to_owner(_path: &Path) -> io::Result<()> {
    Ok(())
}
