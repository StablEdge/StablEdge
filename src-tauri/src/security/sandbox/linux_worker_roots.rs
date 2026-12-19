//! 长驻 Worker 要绑进沙箱的目录：推出解释器的安装根，并在碰启动器之前查这些目录能不能绑。
//! 不合要求就不启动，原因（哪个目录、撞了哪一类）由调用方记进日志，不带给插件一侧。

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use super::linux_args::SystemRoots;
use super::linux_worker::WorkerRoots;
use crate::storage::data_root::{self, DataRoot};

/// 内置解释器所在的子目录名：`<安装根>/bin/python3`、`<安装根>/bin/node`。
const RUNTIME_BIN_DIR: &str = "bin";

/// 被拒绝的是哪一个目录（只进日志）。
pub(super) const ROLE_PACKAGE: &str = "package";
pub(super) const ROLE_RUNTIME: &str = "runtime";
pub(super) const ROLE_DATA: &str = "data";

/// 受保护目录的类别（只进日志）：用户的四类目录，和本应用自己的目录。
pub(super) const USER_DIR_HOME: &str = "home";
pub(super) const USER_DIR_CONFIG: &str = "config";
pub(super) const USER_DIR_DATA: &str = "data";
pub(super) const USER_DIR_CACHE: &str = "cache";
pub(super) const USER_DIR_APP: &str = "app";

/// 不得被绑定目录包住的一个目录（用户的，或本应用自己的）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ProtectedDir {
    /// 类别：`USER_DIR_*` 之一。
    pub kind: &'static str,
    pub path: PathBuf,
}

/// 为什么不能绑。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum RefusalReason {
    /// 不是绝对路径。
    NotAbsolute,
    /// 是根目录。
    FilesystemRoot,
    /// 包住或就是受保护的某个目录（用户的，或本应用自己的），带的是类别（`USER_DIR_*`）。
    CoversUserDir(&'static str),
    /// 数据目录（可写）和可执行的目录一个在另一个之下。
    DataOverlapsExecutable,
    /// 和临时目录的基目录（`sandbox-tmp`）叠在一起：就是它、在它里面，或在它上面。
    OverlapsTempBase,
}

/// 一次拒绝：哪个目录、路径、原因。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct RootRefusal {
    /// `ROLE_*` 之一。解释器这一项的路径是推出来的安装根，不是调用方给的那个目录。
    pub role: &'static str,
    pub path: PathBuf,
    pub reason: RefusalReason,
}

/// 当前用户的主目录和配置、数据、缓存目录，加上本应用自己的目录（[`app_dirs`]）。目录存在时取规范
/// 路径，和 [`WorkerRoots`] 的写法对得上。
pub(super) fn protected_user_dirs() -> Vec<ProtectedDir> {
    let user_dirs = [
        (USER_DIR_HOME, dirs::home_dir()),
        (USER_DIR_CONFIG, dirs::config_dir()),
        (USER_DIR_DATA, dirs::data_dir()),
        (USER_DIR_DATA, dirs::data_local_dir()),
        (USER_DIR_CACHE, dirs::cache_dir()),
    ]
    .into_iter()
    .filter_map(|(kind, dir)| Some(protected_dir(kind, dir?)));
    user_dirs.chain(app_dirs(data_root::current())).collect()
}

/// 本应用自己的目录：数据根，和本机应用目录下的 Skill 快照基目录、调用临时目录基目录（和产品目录保护
/// 用同一份名单，`DataRoot::protected_app_data_roots`）。
///
/// 用户的数据、配置目录已经拦住了「绑进来的目录在应用目录上面」这个方向，缺的是「绑进来的就是应用目录」：
/// 解释器装在 `<数据根>/bin` 或 `<本机应用目录>/bin` 下时，推出来的安装根就是整个数据根或本机应用目录，
/// 绑进去等于把所有账号的数据、别的调用的临时文件交给 Worker 读。本机应用目录自己不用另列：它包住
/// 两个基目录，绑它一样会被拒。应用目录**里面**的目录（装在数据根下的插件包、插件的数据目录）照常能绑。
pub(super) fn app_dirs(data_root: &DataRoot) -> impl Iterator<Item = ProtectedDir> {
    data_root
        .protected_app_data_roots()
        .into_iter()
        .map(|dir| protected_dir(USER_DIR_APP, dir))
}

fn protected_dir(kind: &'static str, dir: PathBuf) -> ProtectedDir {
    let path = dir.canonicalize().unwrap_or(dir);
    ProtectedDir { kind, path }
}

/// 解释器的安装根，也就是要另外绑进沙箱的目录；解释器在系统目录里时不用另给。
///
/// 内置解释器在 `<安装根>/bin/` 下，标准库在 `<安装根>/lib/` 下，只给 `bin` 的话解释器找不到
/// 标准库，所以目录名是 `bin` 时取它的上一级；不是 `bin` 就取这个目录自己。
pub(super) fn runtime_root(runtime_dir: &Path, system: &SystemRoots) -> Option<PathBuf> {
    let in_system_dir = system
        .executable
        .iter()
        .any(|root| runtime_dir.starts_with(root));
    if in_system_dir {
        return None;
    }
    let is_bin = runtime_dir.file_name() == Some(OsStr::new(RUNTIME_BIN_DIR));
    let root = match runtime_dir.parent() {
        Some(parent) if is_bin => parent,
        _ => runtime_dir,
    };
    Some(root.to_path_buf())
}

/// 查要绑进沙箱的目录，返回解释器的安装根。
///
/// - 都得是绝对路径，不能是根目录。
/// - 都不得包住受保护的目录（`protected`：用户的主目录和配置、数据、缓存目录，本应用自己的目录），也不得就是
///   它们。解释器的安装根是按目录名推出来的（见 [`runtime_root`]），解释器落在 `~/bin`、
///   `~/.local/bin` 这类地方时推出来的就是主目录或 `~/.local`，绑进去等于把用户的文件和本应用
///   的数据交给 Worker 读。
/// - 数据目录（可写）和包目录、解释器的安装根（可执行）不得一个在另一个之下：启动器会拒绝，
///   这里先拦下来。
pub(super) fn check_roots(
    roots: &WorkerRoots,
    system: &SystemRoots,
    protected: &[ProtectedDir],
) -> Result<Option<PathBuf>, RootRefusal> {
    let refuse = |role: &'static str, path: &Path, reason: RefusalReason| RootRefusal {
        role,
        path: path.to_path_buf(),
        reason,
    };
    let runtime_root = match &roots.runtime_dir {
        Some(dir) if dir.is_absolute() => runtime_root(dir, system),
        Some(dir) => return Err(refuse(ROLE_RUNTIME, dir, RefusalReason::NotAbsolute)),
        None => None,
    };
    let executable = [
        (ROLE_PACKAGE, Some(&roots.package_root)),
        (ROLE_RUNTIME, runtime_root.as_ref()),
    ];
    let bound = executable
        .into_iter()
        .chain([(ROLE_DATA, roots.data_dir.as_ref())]);
    for (role, root) in bound {
        let Some(root) = root else {
            continue;
        };
        if !root.is_absolute() {
            return Err(refuse(role, root, RefusalReason::NotAbsolute));
        }
        // 绝对路径里只有根目录没有上一级。
        if root.parent().is_none() {
            return Err(refuse(role, root, RefusalReason::FilesystemRoot));
        }
        if let Some(dir) = protected.iter().find(|dir| dir.path.starts_with(root)) {
            return Err(refuse(role, root, RefusalReason::CoversUserDir(dir.kind)));
        }
    }
    if let Some(data_dir) = &roots.data_dir {
        let overlaps = executable
            .into_iter()
            .filter_map(|(_, root)| root)
            .any(|root| data_dir.starts_with(root) || root.starts_with(data_dir));
        if overlaps {
            let reason = RefusalReason::DataOverlapsExecutable;
            return Err(refuse(ROLE_DATA, data_dir, reason));
        }
    }
    Ok(runtime_root)
}

/// 要绑的目录不得和临时目录的基目录叠在一起。`temp_base` 是 `<本机应用目录>/sandbox-tmp` 解析掉符号链接后
/// 的路径，各次脚本调用、各个 Worker 的临时目录都在它下面；`runtime_root` 是 [`check_roots`] 的返回值。
///
/// 数据目录（可写）就是它、在它上面：Worker 写得到别人的临时文件。在它里面：那是把某次调用或别的 Worker
/// 的临时目录当成了数据目录。包目录、解释器的安装根（只读、可执行）同样查：在上面就读得到别人的临时文件，
/// 在里面则是在执行别人能写的地方里的程序。系统目录（`/usr`、`/etc` 等）不查，和脚本调用一样是已知限制。
///
/// 正式路径上「就是它、在它上面」在 [`check_roots`] 里已经按「包住本应用的目录」拒过（[`app_dirs`]），
/// 这里补上「在它里面」，并且不依赖那份名单。
pub(super) fn check_apart_from_temp(
    roots: &WorkerRoots,
    runtime_root: Option<&Path>,
    temp_base: &Path,
) -> Result<(), RootRefusal> {
    let bound = [
        (ROLE_PACKAGE, Some(roots.package_root.as_path())),
        (ROLE_RUNTIME, runtime_root),
        (ROLE_DATA, roots.data_dir.as_deref()),
    ];
    for (role, root) in bound {
        let Some(root) = root else {
            continue;
        };
        if root.starts_with(temp_base) || temp_base.starts_with(root) {
            return Err(RootRefusal {
                role,
                path: root.to_path_buf(),
                reason: RefusalReason::OverlapsTempBase,
            });
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "linux_worker_roots_tests.rs"]
mod tests;
