//! 要护住的目录：名单从哪来，一次调用怎么用它算出给启动器的 `--mask`。
//!
//! 怎么算在 `linux_mask.rs`（纯函数，不碰系统）；这里是碰系统的那一半：查磁盘、把还不存在的目录先建
//! 出来、名单登记。只有 Skill 脚本的一次性调用（`linux.rs`）用它；长驻 Worker 绑的目录由
//! `linux_worker_roots.rs` 查，包住本应用目录的一律不启动，用不到遮。
//!
//! # 名单
//!
//! - 数据根、Skill 快照基目录、调用临时目录基目录（`DataRoot::protected_app_data_roots`，和产品目录
//!   保护是同一份）。
//! - 整个本机应用目录（`DataRoot::local_app_dir`）。
//! - 框架自己用的几处：应用数据、配置、本机数据、缓存、日志。网页视图的数据和缓存、窗口状态、下载好
//!   的更新包落在这几处里。位置只有框架知道，启动时向它要一次并登记（[`register_framework_dirs`]）。
//! - 本地 AI 运行时装包用的下载缓存（`ai_runtime::install::short_uv_cache_dir`）。它在系统缓存目录下、
//!   不在上面几处里；里面的包应用之后会在沙箱外面装和跑，脚本往里放东西等于让应用替它执行。
//!
//! - 三平台共用的那道检查（`protected.rs`，`SandboxPolicy::validate`）算出来的、被可写根包住的目录
//!   （[`with_contained`]）。那份名单比上面的多两样：插件数据根（用户可以把它配到数据根外面，里面有插件
//!   网页的登录态）、安装目录。两份名单谁多算谁的。
//!
//! 重复的、互相包含的照给，`linux_mask::plan` 会约掉。还没登记，或者框架有一处答不上来：名单不全，
//! 调用一律不执行（`linux.rs`）。没有「拿不到名单就不遮、照样跑」这条路。
//!
//! 名单是一处一处列出来的：应用以后在主目录里新开一处自己要读回来用的目录，要记得加进来。
//!
//! # 还不存在的目录
//!
//! 名单里的目录还没建、位置又在交进沙箱的路径下面时，脚本可以抢先把它建出来放自己的东西。所以宿主
//! 先把它建出来（0700）再遮；建不出来就不执行。只在真碰上时建，不在启动时把几处全建一遍。
//! 建的时候沿途缺的上级也一并建。别的调用里正在跑的脚本可以抢在前面往缺的那一级放一个符号链接，宿主
//! 会顺着它在别处建出空目录；建完重新算一遍时那个链接会被认出来（`Refusal::LinkInsideRoot`），这次调用
//! 不执行。

use std::io::ErrorKind;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use super::linux_mask::{self, OnDisk, Refusal};
use super::linux_mask_links::LinkAt;
use super::protected::{ContainedProtected, ProtectedKind};
use super::SandboxError;
use crate::ai_runtime::install::short_uv_cache_dir;
use crate::host::paths::HostPaths;
use crate::storage::data_root::{self, DataRoot};

/// 宿主替应用先建出来的目录的权限。
const CREATED_DIR_MODE: u32 = 0o700;
/// 目录建不出来时记进日志的固定写法，和 `Refusal::log_code` 的各个值并列。
const LOG_CREATE_FAILED: &str = "create_failed";

/// 框架自己用的那几处目录。进程里登记一次。
static FRAMEWORK_DIRS: OnceLock<Vec<PathBuf>> = OnceLock::new();

/// 启动时调一次：经宿主路径接口（方案 C，图形版和纯终端宿主同一份）要框架自己用的几处目录并记下来。
/// 有一处要不到就不登记。
pub(crate) fn register_framework_dirs(paths: &dyn HostPaths) {
    let dirs = paths.identifier_dirs();
    let asked = [dirs.data, dirs.config, dirs.local_data, dirs.cache, dirs.log]
        .map(|dir| dir.ok_or(()));
    match all_or_none(asked) {
        Some(dirs) => {
            let _ = FRAMEWORK_DIRS.set(dirs);
        }
        None => tracing::warn!("框架的应用目录有一处取不到，沙箱调用将一律不执行"),
    }
}

/// 全都要到了才算数。
fn all_or_none<E>(asked: impl IntoIterator<Item = Result<PathBuf, E>>) -> Option<Vec<PathBuf>> {
    asked.into_iter().map(Result::ok).collect()
}

/// 这个进程要护住的全部目录。框架那几处还没登记时为 `None`。
pub(super) fn registered() -> Option<Vec<PathBuf>> {
    let framework = FRAMEWORK_DIRS.get()?;
    Some(protected_dirs(data_root::current(), framework))
}

/// [`registered`] 再并上共用检查算出来的那几个（[`with_contained`]）。
pub(super) fn registered_with(
    contained: &[ContainedProtected],
) -> Result<Option<Vec<PathBuf>>, SandboxError> {
    registered()
        .map(|own| with_contained(own, contained))
        .transpose()
}

/// 把共用检查算出来的「被可写根包住的受保护目录」（`ProtectedRoots::contained_in`）并进名单。
///
/// 应用数据类的照遮。安装目录类的只该拒写、还得读得到：启动器现在没有「可写目录里的某一处只读」的做法，
/// 整个遮掉又会让运行时读不到，所以这次调用不执行（和还不会遮的平台同一个错误）。正式包装在系统目录里，
/// 工作区包不住它；开发构建的可执行文件在仓库里，工作区是仓库时会走到这里。
pub(super) fn with_contained(
    mut own: Vec<PathBuf>,
    contained: &[ContainedProtected],
) -> Result<Vec<PathBuf>, SandboxError> {
    for item in contained {
        match item.kind {
            ProtectedKind::AppData => own.push(item.path.clone()),
            ProtectedKind::Install => return Err(SandboxError::WorkspaceProtected),
        }
    }
    Ok(own)
}

fn protected_dirs(data_root: &DataRoot, framework: &[PathBuf]) -> Vec<PathBuf> {
    let mut dirs = data_root.protected_app_data_roots();
    dirs.extend(data_root.local_app_dir());
    dirs.extend_from_slice(framework);
    // 取不到系统缓存目录时它落在给它的目录下面；给数据根，那时算出来的位置已经在名单里。
    dirs.push(short_uv_cache_dir(&data_root.config_dir));
    dirs
}

/// 正式代码查磁盘的办法。
pub(super) fn look_on_disk(path: &Path) -> OnDisk {
    match path.canonicalize() {
        Ok(real) => {
            let is_dir = real.is_dir();
            OnDisk::Found { real, is_dir }
        }
        Err(error) if error.kind() == ErrorKind::NotFound => OnDisk::Missing,
        Err(_) => OnDisk::Unreadable,
    }
}

/// 正式代码看一个路径自己是不是符号链接的办法（不跟最后一级）。
pub(super) fn link_at_on_disk(path: &Path) -> LinkAt {
    match std::fs::read_link(path) {
        Ok(text) => LinkAt::Link(text),
        // 在，但不是链接时系统报的是「参数不对」。
        Err(error) if error.kind() == ErrorKind::InvalidInput => LinkAt::NotLink,
        Err(error) if error.kind() == ErrorKind::NotFound => LinkAt::Missing,
        Err(_) => LinkAt::Unreadable,
    }
}

/// 这次调用为什么护不住。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum MaskFailure {
    Refused(Refusal),
    /// 要先建出来的目录建不出来。
    CreateFailed,
}

impl MaskFailure {
    /// 记进日志的固定写法。
    pub(super) fn log_code(self) -> &'static str {
        match self {
            Self::Refused(refusal) => refusal.log_code(),
            Self::CreateFailed => LOG_CREATE_FAILED,
        }
    }
}

fn create_private(dir: &Path) -> std::io::Result<()> {
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(CREATED_DIR_MODE)
        .create(dir)
}

/// 算这次调用要遮的目录；碰上还不存在的，先建出来再算一遍。`roots` 是交进沙箱的全部路径。
pub(super) fn plan_on_disk(
    protected: &[PathBuf],
    roots: &[PathBuf],
) -> Result<Vec<PathBuf>, MaskFailure> {
    match linux_mask::plan(protected, roots, look_on_disk, link_at_on_disk) {
        Err(Refusal::ProtectedMissing) => {}
        other => return other.map_err(MaskFailure::Refused),
    }
    let missing = linux_mask::missing_inside(protected, roots, look_on_disk);
    for dir in missing.map_err(MaskFailure::Refused)? {
        create_private(&dir).map_err(|_| MaskFailure::CreateFailed)?;
    }
    let masks = linux_mask::plan(protected, roots, look_on_disk, link_at_on_disk);
    masks.map_err(MaskFailure::Refused)
}

/// [`plan_on_disk`] 放到阻塞线程里做。护不住时在日志里记原因（不带路径），这次调用不执行。
pub(super) async fn masks_for(
    protected: Vec<PathBuf>,
    roots: Vec<PathBuf>,
) -> Result<Vec<PathBuf>, SandboxError> {
    let planning = move || plan_on_disk(&protected, &roots);
    match tokio::task::spawn_blocking(planning).await {
        Ok(Ok(masks)) => Ok(masks),
        Ok(Err(failure)) => {
            tracing::warn!(
                reason = failure.log_code(),
                "沙箱护不住应用自己的目录，本次调用不执行"
            );
            Err(SandboxError::Setup)
        }
        Err(_) => Err(SandboxError::Setup),
    }
}

#[cfg(test)]
#[path = "linux_protected_contained_tests.rs"]
mod contained_tests;
#[cfg(test)]
#[path = "linux_protected_tests.rs"]
mod tests;
