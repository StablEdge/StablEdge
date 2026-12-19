//! 算一次沙箱调用要让启动器遮住哪些目录（启动器的 `--mask`，见 `sandbox-launcher/src/mask.rs`）。
//!
//! 工作区可以是用户的整个主目录，应用自己的数据目录、网页视图的数据目录就在里面，脚本必须够不着。
//! 这里只管算，不碰系统（`look` 由调用方给）；名单从哪来、缺的目录先建、怎么接进一次调用见
//! `linux_protected.rs`。
//!
//! 输入两样：
//! - 要护住的目录。给哪几个由调用方定，这里不写死名字和个数，重复的、互相包含的都可以给。
//! - 这次调用交进沙箱的全部路径（[`handed_in`]）。
//!
//! 两边都按真实路径比（解析掉符号链接），按分量比。每个要护住的目录：
//!
//! | 它和交进去的路径 | 怎么办 |
//! |---|---|
//! | 不在任何一条下面（含：有路径落在它里面，如调用临时目录、Skill 快照） | 沙箱里本来就看不到它，不遮 |
//! | 严格落在某条下面 | 遮 |
//! | 就是某条本身 | 遮不了，不执行 |
//!
//! 要遮的再约成互不包含的一组（一个在另一个里面时只留外面那个），按路径排好：启动器不收互相包含的。
//!
//! 护不住就不执行（[`Refusal`]），没有「遮不了就不遮、照样跑」这条路：
//! - 目录还不存在、而它的位置在交进去的路径下面：脚本可以抢先把它建出来、往里放东西等应用来读。
//!   启动器也不收不存在的目录。调用方要遮它，得先把它建出来（[`missing_inside`] 给出是哪几个）。
//! - 它的写法经过符号链接，而那个链接自己在交进去的路径下面：链接指到的地方沙箱里也许看不到，
//!   但脚本可以把链接删掉、在原位建一个真目录放自己的东西。链接钉不住（启动器只钉真目录）。
//!   链接指到的路径中途再经过的链接也算，一级一级查（`linux_mask_links.rs`）。
//! - 包住它的路径里有一条是经符号链接交进去的：沙箱里它在链接名下面也看得到，那个位置遮不了
//!   （启动器要求从 `/` 到被遮目录每一级都是真目录）。
//! - 两个要护住的目录一个在另一个里面，中间还隔着一条交进去的路径：外面那个遮住以后，中间那条
//!   又被绑回来，里面那个就露出来了。
//! - 路径查不了。
//!
//! 给启动器的是真实路径。日志不记路径，只记 [`Refusal::log_code`]。

use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};

use super::linux_args::SystemRoots;
use super::linux_mask_links::{crosses_link, LinkAt};
use super::SandboxPolicy;

/// 查文件系统看到的一个路径。正式代码用的查法是 `linux_protected::look_on_disk`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum OnDisk {
    /// 在。`real` 是解析掉符号链接后的路径。
    Found { real: PathBuf, is_dir: bool },
    /// 不在：它自己或者它的某一级上级不存在。
    Missing,
    /// 查不了：没权限、某一级上级不是目录、链接成环。
    Unreadable,
}

/// 护不住的原因。有一条就不执行。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Refusal {
    /// 交进沙箱的某条路径不存在或查不了。
    RootUnresolved,
    /// 要护住的目录写法不对（不是绝对路径、带 `..`）、查不了，或者那个位置上不是目录。
    ProtectedUnresolved,
    /// 要护住的目录还不存在，位置在交进沙箱的路径下面。
    ProtectedMissing,
    /// 要护住的目录本身被整个交进了沙箱。
    ProtectedIsRoot,
    /// 包住要护住的目录的路径里，有一条是经符号链接交进去的。
    BehindLinkedRoot,
    /// 一个要护住的目录在另一个里面，中间隔着一条交进沙箱的路径。
    NestedBehindRoot,
    /// 要护住的目录的写法经过符号链接，那个链接自己在交进沙箱的路径下面。
    LinkInsideRoot,
}

impl Refusal {
    /// 记进日志的固定写法。
    pub(super) fn log_code(self) -> &'static str {
        match self {
            Self::RootUnresolved => "root_unresolved",
            Self::ProtectedUnresolved => "protected_unresolved",
            Self::ProtectedMissing => "protected_missing",
            Self::ProtectedIsRoot => "protected_is_root",
            Self::BehindLinkedRoot => "behind_linked_root",
            Self::NestedBehindRoot => "nested_behind_root",
            Self::LinkInsideRoot => "link_inside_root",
        }
    }
}

/// 一次调用交进沙箱的全部路径，和 `linux_args::build_run_args` 给 `--ro`、`--rx`、`--rw` 的是同一批
/// （`linux_mask_tests.rs` 里有一条用例盯着两边一致）。
pub(super) fn handed_in(policy: &SandboxPolicy, system: &SystemRoots) -> Vec<PathBuf> {
    let policy_roots = policy
        .readonly_roots
        .iter()
        .chain(&policy.executable_roots)
        .chain(&policy.writable_roots)
        .chain(std::iter::once(&policy.temp_root));
    let system_roots = system.readonly.iter().chain(&system.executable);
    policy_roots.chain(system_roots).cloned().collect()
}

/// 交进沙箱的一条路径。
struct Root {
    real: PathBuf,
    /// 调用方给的写法不是它的真实路径（经了符号链接）。
    linked: bool,
}

fn real_roots(roots: &[PathBuf], look: &impl Fn(&Path) -> OnDisk) -> Result<Vec<Root>, Refusal> {
    let mut resolved = Vec::with_capacity(roots.len());
    for root in roots {
        match look(root) {
            OnDisk::Found { real, .. } => {
                let linked = real != *root;
                resolved.push(Root { real, linked });
            }
            OnDisk::Missing | OnDisk::Unreadable => return Err(Refusal::RootUnresolved),
        }
    }
    Ok(resolved)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    Dir,
    NotDir,
    Missing,
}

/// 要护住的一个目录在磁盘上的位置。
struct Located {
    /// 真实路径。还不存在时，是「存在的最深一级上级」的真实路径接上剩下的几级（不存在的那几级
    /// 里不会有符号链接）。
    path: PathBuf,
    state: State,
}

/// 定位不了（写法不对、查不了）返回 `None`。
fn locate(dir: &Path, look: &impl Fn(&Path) -> OnDisk) -> Option<Located> {
    let has_parent_dir = dir.components().any(|part| part == Component::ParentDir);
    if !dir.is_absolute() || has_parent_dir {
        return None;
    }
    match look(dir) {
        OnDisk::Found { real, is_dir } => {
            let state = if is_dir { State::Dir } else { State::NotDir };
            return Some(Located { path: real, state });
        }
        OnDisk::Unreadable => return None,
        OnDisk::Missing => {}
    }
    // 往上找到存在的那一级。`/` 总是在，所以一定停得下来。
    let mut missing: Vec<&OsStr> = Vec::new();
    let mut current = dir;
    loop {
        missing.push(current.file_name()?);
        current = current.parent()?;
        match look(current) {
            OnDisk::Found { real, is_dir: true } => {
                let mut path = real;
                path.extend(missing.iter().rev());
                let state = State::Missing;
                return Some(Located { path, state });
            }
            OnDisk::Found { is_dir: false, .. } | OnDisk::Unreadable => return None,
            OnDisk::Missing => {}
        }
    }
}

/// 这个目录要不要遮。要遮时返回包住它的最深一条路径；沙箱里看不到它时返回 `None`。
fn covering<'a>(located: &Located, roots: &'a [Root]) -> Result<Option<&'a Path>, Refusal> {
    let mut around: Vec<&'a Root> = Vec::new();
    for root in roots {
        if located.path.starts_with(&root.real) {
            around.push(root);
        }
    }
    // 包住同一个目录的路径都在它的上级链上，分量最多的就是最深的。
    around.sort_by_key(|root| root.real.components().count());
    let Some(&deepest) = around.last() else {
        return Ok(None);
    };
    if deepest.real == located.path {
        return Err(Refusal::ProtectedIsRoot);
    }
    if around.iter().any(|root| root.linked) {
        return Err(Refusal::BehindLinkedRoot);
    }
    match located.state {
        State::Dir => Ok(Some(&deepest.real)),
        State::NotDir => Err(Refusal::ProtectedUnresolved),
        State::Missing => Err(Refusal::ProtectedMissing),
    }
}

/// 约成互不包含的一组，按路径排好。每项带着包住它的最深一条路径。
fn reduce(mut wanted: Vec<(PathBuf, &Path)>) -> Result<Vec<PathBuf>, Refusal> {
    // 路径按分量比大小，上级一定排在它下面的目录前面。
    wanted.sort();
    let mut kept: Vec<PathBuf> = Vec::new();
    for (path, deepest_root) in wanted {
        let Some(outer) = kept.iter().find(|outer| path.starts_with(outer)) else {
            kept.push(path);
            continue;
        };
        // 外面那个遮住以后，这条路径又被绑回来，`path` 在它下面露出来。
        if deepest_root.starts_with(outer) {
            return Err(Refusal::NestedBehindRoot);
        }
    }
    Ok(kept)
}

/// 这次调用要遮的目录：真实路径，互不包含，按路径排好；一个都不用遮时是空的。
/// `link_at` 看一个路径自己是不是链接，正式代码用 `linux_protected::link_at_on_disk`。
pub(super) fn plan(
    protected: &[PathBuf],
    roots: &[PathBuf],
    look: impl Fn(&Path) -> OnDisk,
    link_at: impl Fn(&Path) -> LinkAt,
) -> Result<Vec<PathBuf>, Refusal> {
    let roots = real_roots(roots, &look)?;
    // 链接自己的位置在不在交进沙箱的路径下面。
    let handed_in = |link: &Path| roots.iter().any(|root| link.starts_with(&root.real));
    let mut wanted: Vec<(PathBuf, &Path)> = Vec::new();
    for dir in protected {
        let located = locate(dir, &look).ok_or(Refusal::ProtectedUnresolved)?;
        let swappable = crosses_link(dir, handed_in, &link_at);
        if swappable.ok_or(Refusal::ProtectedUnresolved)? {
            return Err(Refusal::LinkInsideRoot);
        }
        let Some(deepest_root) = covering(&located, &roots)? else {
            continue;
        };
        if wanted.iter().all(|(path, _)| *path != located.path) {
            wanted.push((located.path, deepest_root));
        }
    }
    reduce(wanted)
}

/// 还不存在、位置又在交进沙箱的路径下面的那几个要护住的目录（真实路径，不重复）。调用方把它们
/// 建出来以后再 [`plan`]。
pub(super) fn missing_inside(
    protected: &[PathBuf],
    roots: &[PathBuf],
    look: impl Fn(&Path) -> OnDisk,
) -> Result<Vec<PathBuf>, Refusal> {
    let roots = real_roots(roots, &look)?;
    let mut missing: Vec<PathBuf> = Vec::new();
    for dir in protected {
        let located = locate(dir, &look).ok_or(Refusal::ProtectedUnresolved)?;
        let around = |root: &Root| located.path.starts_with(&root.real);
        let inside = roots.iter().any(around);
        if located.state == State::Missing && inside && !missing.contains(&located.path) {
            missing.push(located.path);
        }
    }
    Ok(missing)
}

#[cfg(test)]
#[path = "linux_mask_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "linux_mask_link_tests.rs"]
mod link_tests;
