//! 凭据文件的权限层（Unix）。读写布局、条目名都在 `file_vault`，那边不碰权限；这里只管两件事：
//!
//! - 建的时候就是私有的：目录用 `DirBuilder::mode(0700)`、文件用 `open(O_CREAT|O_EXCL, 0600)`
//!   一步建成，不是先建再 chmod；都带 `O_NOFOLLOW` / 不跟随符号链接。
//! - **每次读之前**核对：属主必须是当前 euid，权限里不能有组和其他人的位，类型必须是真目录 /
//!   普通文件（符号链接不算）。不符就拒读，报 [`InsecureCredentialPath`]，**不自动修**，免得把
//!   别人放进来的文件「修」成自己的再读。
//!
//! 别的平台（如 Windows 用 ACL）另写一层，导出同样几个函数，`file_vault` 不用改。

use std::fmt;
use std::fs;
use std::io;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

/// 凭据目录的权限。
pub(crate) const DIR_MODE: u32 = 0o700;
/// 凭据文件（含临时文件）的权限。
pub(crate) const FILE_MODE: u32 = 0o600;
/// 权限位里属于组和其他人的部分；有任何一位就拒读。
const GROUP_OTHER_BITS: u32 = 0o077;
/// 只看权限位（含 setuid / setgid / sticky），不看文件类型位。
const PERMISSION_BITS: u32 = 0o7777;
/// 错误文本的固定开头，日志和界面上按它认。
pub(crate) const INSECURE_CODE: &str = "CREDENTIAL_FILE_INSECURE";

/// 凭据目录或文件不安全，拒绝读取。只带路径和原因，不带内容。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct InsecureCredentialPath {
    pub(crate) path: PathBuf,
    pub(crate) problem: InsecureProblem,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum InsecureProblem {
    /// 属主不是当前用户（euid）。
    NotOwnedByUser { owner: u32, euid: u32 },
    /// 组或其他人有权限。
    GroupOrOtherAccess { mode: u32 },
    /// 不是真目录 / 普通文件（例如符号链接、管道）。
    WrongKind,
}

impl fmt::Display for InsecureCredentialPath {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let path = self.path.display();
        match self.problem {
            InsecureProblem::NotOwnedByUser { owner, euid } => write!(
                f,
                "{INSECURE_CODE}: {path} is owned by uid {owner}, not the current user {euid}"
            ),
            InsecureProblem::GroupOrOtherAccess { mode } => write!(
                f,
                "{INSECURE_CODE}: {path} has mode {mode:o}; group and others must have no access"
            ),
            InsecureProblem::WrongKind => write!(
                f,
                "{INSECURE_CODE}: {path} is not a plain directory or regular file"
            ),
        }?;
        write!(
            f,
            " (fix by hand: chown to yourself, chmod {DIR_MODE:o} the directory and \
             {FILE_MODE:o} the files, or delete it and sign in again)"
        )
    }
}

impl std::error::Error for InsecureCredentialPath {}

/// 包成 `PermissionDenied` 的 IO 错误，上层按无权访问报。
fn insecure(path: &Path, problem: InsecureProblem) -> io::Error {
    let error = InsecureCredentialPath {
        path: path.to_path_buf(),
        problem,
    };
    io::Error::new(io::ErrorKind::PermissionDenied, error)
}

pub(crate) fn effective_uid() -> u32 {
    // SAFETY: geteuid 没有参数、不读写内存，按 POSIX 总是成功。
    unsafe { libc::geteuid() }
}

fn check(path: &Path, metadata: &fs::Metadata, want_dir: bool) -> io::Result<()> {
    let right_kind = if want_dir {
        metadata.is_dir()
    } else {
        metadata.is_file()
    };
    if !right_kind {
        return Err(insecure(path, InsecureProblem::WrongKind));
    }
    let (owner, euid) = (metadata.uid(), effective_uid());
    if owner != euid {
        return Err(insecure(
            path,
            InsecureProblem::NotOwnedByUser { owner, euid },
        ));
    }
    let mode = metadata.mode() & PERMISSION_BITS;
    if mode & GROUP_OTHER_BITS != 0 {
        return Err(insecure(path, InsecureProblem::GroupOrOtherAccess { mode }));
    }
    Ok(())
}

/// 核对一个已有目录；不存在时报 `NotFound`（调用方当作没有条目）。不跟随符号链接。
pub(crate) fn verify_dir(dir: &Path) -> io::Result<()> {
    let metadata = fs::symlink_metadata(dir)?;
    check(dir, &metadata, true)
}

/// 建目录（缺的每一级都是 0700），再核对；已有目录权限不对时报错，不改它。
pub(crate) fn ensure_private_dir(dir: &Path) -> io::Result<()> {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(DIR_MODE)
        .create(dir)?;
    verify_dir(dir)
}

/// 打开一个凭据文件来读：不跟随符号链接，打开后对着句柄核对（没有先查后开的空档）。
pub(crate) fn open_for_read(path: &Path) -> io::Result<fs::File> {
    let opened = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path);
    let file = match opened {
        Ok(file) => file,
        Err(error) if error.raw_os_error() == Some(libc::ELOOP) => {
            return Err(insecure(path, InsecureProblem::WrongKind));
        }
        Err(error) => return Err(error),
    };
    check(path, &file.metadata()?, false)?;
    Ok(file)
}

/// 新建一个只有本用户可读写的文件；已存在（含符号链接）就失败，不复用别人放的文件。
pub(crate) fn create_private_file(path: &Path) -> io::Result<fs::File> {
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(FILE_MODE)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
}

/// 改名后把目录项也落盘；失败不影响结果。
pub(crate) fn sync_dir(dir: &Path) {
    if let Ok(handle) = fs::File::open(dir) {
        let _ = handle.sync_all();
    }
}
