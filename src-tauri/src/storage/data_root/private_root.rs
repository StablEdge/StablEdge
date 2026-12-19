//! Unix 上数据根只给本人用（里面有桥文件口令、会话、数据库）：
//!
//! - 还不存在时按 [`PRIVATE_DIR_MODE`] 新建（缺的上级目录同样）；
//! - 已经存在、带组或其他人的权限位时收紧到 [`PRIVATE_DIR_MODE`]：只动数据根这一层、不递归；
//!   先核对属主是本进程的有效用户，不是就不动；不是真目录（符号链接等）也不动。
//!
//! 宿主冷启动第一步（日志还没起，日志目录就在数据根里）调 [`secure_current`]，结果在日志就绪后
//! 由 [`log_outcome`]（`data_root::log_resolution` 里）记一行。之后各处 `create_dir_all(<数据根>/…)` 碰到的都是已经建好的数据根。
//! Windows 不走这里（`%APPDATA%` 的权限由系统按用户隔离）。

use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
use std::path::Path;
use std::sync::OnceLock;

/// 数据根的权限：只有本人能进。
const PRIVATE_DIR_MODE: u32 = 0o700;
/// 组和其他人的全部权限位。
const GROUP_OTHER_BITS: u32 = 0o077;
/// 权限位（不含文件类型）。
const MODE_BITS: u32 = 0o7777;

/// 处理结果（只记日志，不影响启动）。
#[derive(Debug, Clone, PartialEq, Eq)]
enum Outcome {
    /// 原来没有，按私有权限建好了。
    Created,
    /// 已经只有本人能用，没动。
    AlreadyPrivate,
    /// 收紧了：原来的权限位。
    Tightened { from: u32 },
    /// 属主不是本进程的有效用户，没动。
    NotOwner { owner: u32, euid: u32 },
    /// 不是真目录（符号链接等），没动。
    NotDirectory,
    /// 本平台拿不到有效用户，核对不了属主，没动。
    OwnerUnknown,
    /// 建目录、读属性或改权限失败。
    Failed(String),
}

static OUTCOME: OnceLock<Outcome> = OnceLock::new();

/// 冷启动时调一次（在建日志目录之前）：按本进程数据根处理，结果留给 [`log_outcome`]。
pub fn secure_current() {
    let _ = OUTCOME.set(secure_with(&super::current().config_dir, effective_uid()));
}

/// 日志就绪后记一行（新建、本来就私有、核对不了属主时不记）。
pub(super) fn log_outcome() {
    let Some(outcome) = OUTCOME.get() else {
        return;
    };
    let path = super::current().config_dir.display();
    match outcome {
        Outcome::Created | Outcome::AlreadyPrivate | Outcome::OwnerUnknown => {}
        Outcome::Tightened { from } => tracing::info!(
            path = %path,
            from = %format!("{from:o}"),
            to = %format!("{PRIVATE_DIR_MODE:o}"),
            "data root permissions tightened"
        ),
        Outcome::NotOwner { owner, euid } => tracing::warn!(
            path = %path, owner, euid,
            "data root not owned by current user, permissions left as is"
        ),
        Outcome::NotDirectory => tracing::warn!(
            path = %path,
            "data root is not a plain directory, permissions left as is"
        ),
        Outcome::Failed(error) => tracing::warn!(
            path = %path, error = %error,
            "secure data root permissions failed"
        ),
    }
}

/// 处理 `root`；`euid` 为 `None` 时只管新建、不收紧已有目录。
fn secure_with(root: &Path, euid: Option<u32>) -> Outcome {
    let metadata = match std::fs::symlink_metadata(root) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return create(root),
        Err(error) => return Outcome::Failed(error.to_string()),
    };
    if !metadata.file_type().is_dir() {
        return Outcome::NotDirectory;
    }
    let mode = metadata.permissions().mode() & MODE_BITS;
    if mode & GROUP_OTHER_BITS == 0 {
        return Outcome::AlreadyPrivate;
    }
    let Some(euid) = euid else {
        return Outcome::OwnerUnknown;
    };
    if metadata.uid() != euid {
        return Outcome::NotOwner {
            owner: metadata.uid(),
            euid,
        };
    }
    match std::fs::set_permissions(root, std::fs::Permissions::from_mode(PRIVATE_DIR_MODE)) {
        Ok(()) => Outcome::Tightened { from: mode },
        Err(error) => Outcome::Failed(error.to_string()),
    }
}

/// 新建数据根（缺的上级目录一并按私有权限建，与 `~/.config` 的通常权限一致）。
fn create(root: &Path) -> Outcome {
    let built = std::fs::DirBuilder::new()
        .recursive(true)
        .mode(PRIVATE_DIR_MODE)
        .create(root);
    match built {
        Ok(()) => Outcome::Created,
        Err(error) => Outcome::Failed(error.to_string()),
    }
}

/// 本进程的有效用户。
#[cfg(target_os = "linux")]
fn effective_uid() -> Option<u32> {
    // SAFETY: geteuid 没有参数，不会失败。
    Some(unsafe { libc::geteuid() })
}

/// 只有 Linux 依赖 libc：别的 Unix 上核对不了属主，已有目录一律不动。
#[cfg(not(target_os = "linux"))]
fn effective_uid() -> Option<u32> {
    None
}

#[cfg(test)]
#[path = "private_root_tests.rs"]
mod tests;
