//! 联网的 Skill 脚本解析域名要读 `/etc/resolv.conf`；这里定要不要、能不能把它指向的文件交进沙箱。
//!
//! 沙箱里有整个 `/etc`（只读），没有 `/run`。看过的三台系统（Ubuntu 22.04、24.04，Fedora 44）上
//! `/etc/resolv.conf` 都是指到 `/run/systemd/resolve/stub-resolv.conf` 的链接：不另外交进去，沙箱里这个
//! 链接是断的，脚本一个真域名都解析不了（11-22 在这三台的虚拟机里用真启动器试过，结果记在
//! docs/Linux沙箱已验证系统.md）。
//!
//! - 只在带联网的调用里看；不联网的不查文件系统。
//! - 交的是链接指向的那**一个文件**（只读），不是它所在的目录：那个目录里还有 systemd-resolved 的
//!   控制 socket，绑目录的话沙箱里连得上它（同一次试验里看到的）。
//! - 文件按它在宿主上的真实路径绑进去，沙箱里顺着 `/etc/resolv.conf` 这个链接走到的就是它。所以只认
//!   「链接一路都在沙箱看得到的系统目录里走，走出去的第一步就是那个真实文件」这一种。中间还要经过
//!   别处的链接的（比如经 `/var/run`），沙箱里走不通，不绑。
//! - 真实路径只认 `/run` 下面、且不在 `/run/user` 下面的普通文件。别处的不绑。
//! - 交不进去不算沙箱不可用：调用照常执行，脚本那边报域名解析失败，这里只记一行日志。日志不记路径。
//! - 每次调用重新看，不记结论：换网络以后系统会改这个文件。
//!
//! 文件里写的域名服务器在三台上都是本机回环上的 `127.0.0.53`，脚本够得着它是因为联网的调用和宿主
//! 共用网络命名空间；这里不看文件内容。

use std::path::{Component, Path, PathBuf};

use super::linux_args::{SystemRoots, SYSTEM_ETC, SYSTEM_USR};
use super::linux_ca_bundle::ResolvedFile;
use super::{NetworkPolicy, SandboxPolicy};

/// C 库和各语言的解析器读的固定位置。
pub(super) const RESOLV_CONF: &str = "/etc/resolv.conf";
const ROOT: &str = "/";
/// 沙箱里一定看得到的系统目录（`linux_args.rs` 每次调用都给）：链接在这里面走，沙箱里也走得通。
const VISIBLE_ROOTS: [&str; 2] = [SYSTEM_ETC, SYSTEM_USR];
/// 系统服务放运行期文件的地方。三台系统上解析配置的真实文件都在这下面。
const BINDABLE_ROOT: &str = "/run";
/// 各用户自己的运行期目录在这下面，里面的文件用户自己能写，不是系统的解析配置。
const NEVER_BIND_ROOT: &str = "/run/user";
/// 最多跟几个链接。三台系统上都只有一个。
const MAX_LINK_HOPS: usize = 8;

/// 交不进去的原因。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Unusable {
    /// 没有这个文件，或者链接指向的文件不存在。
    Missing,
    /// 解开以后不是普通文件。
    NotRegularFile,
    /// 链接要经过沙箱看不到的地方才到得了真实文件，或者一环套一环太长。
    LinkChain,
    /// 真实文件不在认的范围里。
    OutsideRun,
}

impl Unusable {
    /// 记进日志的固定写法。
    fn log_code(self) -> &'static str {
        match self {
            Self::Missing => "missing",
            Self::NotRegularFile => "not_regular_file",
            Self::LinkChain => "link_chain",
            Self::OutsideRun => "outside_run",
        }
    }
}

/// 这次调用的解析配置怎么办。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum ResolvConf {
    /// 不联网：不看。
    NotNeeded,
    /// 真实文件本来就在沙箱看得到的地方：不用加什么。
    AlreadyVisible,
    /// 把这个文件只读交进沙箱。
    Bind(PathBuf),
    /// 交不进去。
    Unusable(Unusable),
}

/// 查文件系统：这个路径是链接就返回链接里写的文字，不是链接或不存在返回 `None`。
pub(super) fn read_link_on_disk(path: &Path) -> Option<PathBuf> {
    std::fs::read_link(path).ok()
}

/// 链接 `link` 里写着 `text` 时它指向哪里，只按字面算（`..` 直接退一级，不查文件系统）。
/// 路上有目录本身是链接时字面算出来的不对，所以调用方还要拿它和真实路径比。
pub(super) fn link_target(link: &Path, text: &Path) -> PathBuf {
    let base = link.parent().unwrap_or(Path::new(ROOT));
    let mut target = PathBuf::from(ROOT);
    for component in base.components().chain(text.components()) {
        match component {
            // `text` 是绝对路径时从头来。
            Component::RootDir => target = PathBuf::from(ROOT),
            Component::ParentDir => {
                target.pop();
            }
            Component::Normal(name) => target.push(name),
            Component::CurDir | Component::Prefix(_) => {}
        }
    }
    target
}

fn is_under(path: &Path, roots: &[&str]) -> bool {
    roots.iter().any(|root| path.starts_with(root))
}

/// 从 `/etc/resolv.conf` 起顺着链接走，只在沙箱看得到的系统目录里读链接；返回走出这些目录的第一步，
/// 或者在这些目录里走到的不是链接的那个路径。链接太多返回 `None`。
fn follow_visible_links(read_link: impl Fn(&Path) -> Option<PathBuf>) -> Option<PathBuf> {
    let mut current = PathBuf::from(RESOLV_CONF);
    let mut hops = 0;
    loop {
        if !is_under(&current, &VISIBLE_ROOTS) {
            return Some(current);
        }
        match read_link(&current) {
            None => return Some(current),
            Some(_) if hops == MAX_LINK_HOPS => return None,
            Some(text) => {
                hops += 1;
                current = link_target(&current, &text);
            }
        }
    }
}

/// 认的范围：`/run` 下面，不在 `/run/user` 下面。
fn is_bindable(path: &Path) -> bool {
    path.starts_with(BINDABLE_ROOT) && !path.starts_with(NEVER_BIND_ROOT)
}

/// 策略里已经交给沙箱的目录里有没有它。
fn in_policy_roots(path: &Path, policy: &SandboxPolicy) -> bool {
    policy
        .readonly_roots
        .iter()
        .chain(&policy.executable_roots)
        .chain(&policy.writable_roots)
        .chain(std::iter::once(&policy.temp_root))
        .any(|root| path.starts_with(root))
}

/// 按策略和系统上的样子定。不联网时不查文件系统。`read_link`、`resolve` 由调用方给（正式代码查
/// 文件系统），这里不碰系统。
pub(super) fn decide(
    policy: &SandboxPolicy,
    read_link: impl Fn(&Path) -> Option<PathBuf>,
    resolve: impl Fn(&Path) -> Option<ResolvedFile>,
) -> ResolvConf {
    match &policy.network {
        NetworkPolicy::Deny => return ResolvConf::NotNeeded,
        NetworkPolicy::HttpsProxyAllowlist { .. } => {}
    }
    let file = match resolve(Path::new(RESOLV_CONF)) {
        Some(file) => file,
        None => return ResolvConf::Unusable(Unusable::Missing),
    };
    if !file.is_regular_file {
        return ResolvConf::Unusable(Unusable::NotRegularFile);
    }
    // 沙箱里顺着链接走到的路径，要正好是宿主上的真实文件：绑进去的是真实路径。
    if follow_visible_links(read_link).as_deref() != Some(file.real_path.as_path()) {
        return ResolvConf::Unusable(Unusable::LinkChain);
    }
    if is_under(&file.real_path, &VISIBLE_ROOTS) || in_policy_roots(&file.real_path, policy) {
        return ResolvConf::AlreadyVisible;
    }
    if is_bindable(&file.real_path) {
        return ResolvConf::Bind(file.real_path);
    }
    ResolvConf::Unusable(Unusable::OutsideRun)
}

/// 带联网的调用：要交的文件加进这次调用的只读系统路径。返回值只给测试看。
pub(super) fn apply(
    system: &mut SystemRoots,
    policy: &SandboxPolicy,
    read_link: impl Fn(&Path) -> Option<PathBuf>,
    resolve: impl Fn(&Path) -> Option<ResolvedFile>,
) -> ResolvConf {
    let decision = decide(policy, read_link, resolve);
    match &decision {
        ResolvConf::NotNeeded | ResolvConf::AlreadyVisible => {}
        ResolvConf::Bind(target) => {
            system.readonly.push(target.clone());
            tracing::info!("联网的沙箱调用：已把系统的域名解析配置只读交进沙箱");
        }
        ResolvConf::Unusable(reason) => tracing::warn!(
            reason = reason.log_code(),
            "联网的沙箱调用：系统的域名解析配置交不进沙箱，脚本可能解析不了域名"
        ),
    }
    decision
}

#[cfg(test)]
#[path = "linux_resolv_conf_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "linux_resolv_conf_link_tests.rs"]
mod link_tests;
