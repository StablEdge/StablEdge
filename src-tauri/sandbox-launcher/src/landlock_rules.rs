//! Landlock 文件系统、网络和作用域限制。
//!
//! 外层 bubblewrap 已经用挂载命名空间决定「看得见什么」，这一层再决定
//! 「看得见的东西能做什么」：即使外层挂载配置出错，这里也只放行调用方点名的路径。

use std::io;
use std::os::fd::{AsFd, AsRawFd};
use std::path::Path;

use landlock::{
    make_bitflags, Access, AccessFs, AccessNet, BitFlags, CompatLevel, Compatible, PathBeneath,
    PathFd, Ruleset, RulesetAttr, RulesetCreatedAttr, RulesetStatus, Scope, ABI,
};

use crate::args::{InnerArgs, NetPolicy};
use crate::error::SbxError;

/// 本 crate 依赖的 landlock 0.4.7 支持的最高 ABI。升级 landlock crate 时要同步
/// 检查这里，并重新核对下面三组权限是否需要纳入新的访问位。
pub const LANDLOCK_ABI: ABI = ABI::V9;

/// 规则处理的全部文件访问位：用最高 ABI 的全集，老内核由尽力而为模式自动降级。
/// 处理了而没有放行的访问位一律被拒，比如建字符设备、块设备、对设备文件 ioctl，
/// 以及连接沙箱外建的路径名 Unix socket（ResolveUnix，ABI 9，见 rw_access 的说明）。
pub fn handled_fs() -> BitFlags<AccessFs> {
    AccessFs::from_all(LANDLOCK_ABI)
}

/// `--ro`：读文件、读目录。
pub fn ro_access() -> BitFlags<AccessFs> {
    make_bitflags!(AccessFs::{ReadFile | ReadDir})
}

/// `--rx`：读文件、读目录、执行。
pub fn rx_access() -> BitFlags<AccessFs> {
    make_bitflags!(AccessFs::{ReadFile | ReadDir | Execute})
}

/// `--rw`：读写、建删普通文件 / 目录 / 符号链接 / FIFO / socket、跨目录改名。
///
/// 故意不含 ResolveUnix（ABI 9，连接路径名 Unix socket），`--ro`、`--rx` 也不含。
/// 按 landlock(7)，这一位只管「本规则域之外建的 socket」：目标程序在自己的可写目录里
/// 建 socket 再自己连（多进程程序、语言服务器）不受它限制，不需要放行；放行了反而让
/// 沙箱里的程序能连上宿主放在可写目录里的 socket。所以三组都不给，任何路径上沙箱外
/// 建的路径名 socket 都连不上。内核低于 ABI 9 时这一位被尽力而为模式裁掉，路径名
/// socket 只靠外层挂载命名空间挡（没绑进沙箱的目录里的 socket 根本看不见），所以
/// 宿主不能把放自己 socket 的目录绑进沙箱。
///
/// 故意不含 Execute（可写目录里落地的文件不能直接执行；只防误操作，经动态链接器
/// 仍能运行，见 args.rs 的 check_rw_rx_disjoint）和 MakeChar / MakeBlock
/// （建设备节点等于绕过文件权限访问硬件）。
pub fn rw_access() -> BitFlags<AccessFs> {
    make_bitflags!(AccessFs::{
        ReadFile
        | ReadDir
        | WriteFile
        | Truncate
        | MakeReg
        | MakeDir
        | MakeSym
        | MakeFifo
        | MakeSock
        | RemoveFile
        | RemoveDir
        | Refer
    })
}

/// 纳入处理范围的网络访问位。纳入了而不加任何放行规则，等于全部拒绝。
///
/// - 断网：ABI 4 起能限制的 TCP bind / connect 全部纳入。老内核上会被尽力而为模式降级掉，
///   此时靠 seccomp 的 socket 规则兜底（非 AF_UNIX 的 socket 根本建不出来）。
/// - 不隔离网络：只纳入 TCP bind，连出去不受 Landlock 限制。目标程序不能指定端口去占宿主
///   回环上的 TCP 端口（比如宿主的辅助进程刚放掉、马上要重新占的那个）。这只是第二道：
///   不 bind 直接 listen 时内核会自动分一个临时端口，Landlock 管不到，那条路由 seccomp 拒掉
///   listen 来堵（seccomp_rules_listen.rs 的 `HOST_NET_EPERM`）。ABI 4 之前的内核上这一位被尽力而为
///   模式降级掉，只剩 seccomp 那一道。UDP 不归 Landlock 管，照常能 bind。
pub fn handled_net(net: NetPolicy) -> BitFlags<AccessNet> {
    match net {
        NetPolicy::Deny => AccessNet::from_all(LANDLOCK_ABI),
        NetPolicy::Host => make_bitflags!(AccessNet::{BindTcp}),
    }
}

/// 作用域限制（ABI 6，内核 6.12 起）：不能给沙箱外的进程发信号，不能连沙箱外建的抽象
/// Unix socket（抽象 socket 不走文件系统，文件规则管不到）。
///
/// 故意不接受网络策略作参数：两种策略下都加。断网时抽象 socket 已经被独立的网络命名空间
/// 隔开，这里是第二道；不隔离网络时沙箱和宿主共用网络命名空间，这里是唯一的一道——内核
/// 低于 ABI 6 时它被尽力而为模式裁掉，沙箱里的程序就连得上宿主上的抽象 socket（比如 X11
/// 的）。这是 `--net host` 已知的缺口，启动器不另设补救。
pub fn scopes() -> BitFlags<Scope> {
    Scope::from_all(LANDLOCK_ABI)
}

/// 规则目标不是目录时，去掉只对目录有意义的访问位。内核对文件上的目录权限
/// 会返回 EINVAL；crate 在尽力而为模式下虽然会自动裁掉，但会把整体状态记成
/// 「部分生效」，干扰我们判断，所以在这里先裁好。
///
/// 没有用 `path_beneath_rules`：它确实会按文件 / 目录裁权限，但打不开的路径会被
/// 悄悄跳过，而这里要求路径不存在时报错。
pub fn access_for(access: BitFlags<AccessFs>, is_dir: bool) -> BitFlags<AccessFs> {
    if is_dir {
        access
    } else {
        access & AccessFs::from_file(LANDLOCK_ABI)
    }
}

/// 用已打开的 O_PATH 描述符判断是不是目录，避免「先 stat 路径再打开」之间被替换。
fn fd_is_dir(fd: &PathFd, path: &Path) -> Result<bool, SbxError> {
    // SAFETY: stat 是纯数据结构，全零是合法初值；fstat 只写入这块栈内存，
    // 描述符由 fd 持有，在调用期间有效。O_PATH 描述符可以 fstat（Linux 3.6 起）。
    let mut st: libc::stat = unsafe { std::mem::zeroed() };
    let rc = unsafe { libc::fstat(fd.as_fd().as_raw_fd(), &mut st) };
    if rc != 0 {
        let err = io::Error::last_os_error();
        return Err(SbxError::LandlockFailed(format!(
            "无法读取规则路径的类型 {}：{err}",
            path.display()
        )));
    }
    Ok((st.st_mode & libc::S_IFMT) == libc::S_IFDIR)
}

fn ruleset_error(stage: &str, err: impl std::fmt::Display) -> SbxError {
    SbxError::LandlockFailed(format!("{stage}失败：{err}"))
}

/// 构造并施加 Landlock 规则。内核不支持或规则完全没生效时报错，绝不带着
/// 「没有文件系统限制」的状态继续往下执行。
pub fn apply(args: &InnerArgs) -> Result<(), SbxError> {
    let mut ruleset = Ruleset::default()
        .set_compatibility(CompatLevel::BestEffort)
        .handle_access(handled_fs())
        .map_err(|e| ruleset_error("声明文件访问权限", e))?;

    // 现在两种策略下这一组都不是空的。留着这个判断：哪天又有策略一位都不纳入，不把空集合交给
    // landlock crate（它对空集合是报错还是当没说，没核过，这里不依赖哪一种）。
    let net_access = handled_net(args.net);
    if !net_access.is_empty() {
        ruleset = ruleset
            .handle_access(net_access)
            .map_err(|e| ruleset_error("声明网络访问权限", e))?;
    }

    // 作用域不看网络策略，见 scopes 的说明。
    ruleset = ruleset
        .scope(scopes())
        .map_err(|e| ruleset_error("声明作用域限制", e))?;

    let mut created = ruleset
        .create()
        .map_err(|e| ruleset_error("创建规则集", e))?;

    let groups = [
        (&args.ro, ro_access(), "--ro"),
        (&args.rx, rx_access(), "--rx"),
        (&args.rw, rw_access(), "--rw"),
    ];
    for (paths, access, option) in groups {
        for path in paths {
            let fd = PathFd::new(path).map_err(|e| {
                SbxError::LandlockFailed(format!("{option} 的路径无法打开 {}：{e}", path.display()))
            })?;
            let access = access_for(access, fd_is_dir(&fd, path)?);
            created = created
                .add_rule(PathBeneath::new(fd, access))
                .map_err(|e| {
                    SbxError::LandlockFailed(format!(
                        "添加 {option} 规则失败 {}：{e}",
                        path.display()
                    ))
                })?;
        }
    }

    let status = created
        .restrict_self()
        .map_err(|e| ruleset_error("施加规则", e))?;
    if status.ruleset == RulesetStatus::NotEnforced {
        return Err(SbxError::LandlockUnavailable(format!(
            "内核不支持或没有启用 Landlock，规则没有生效（{:?}）",
            status.landlock
        )));
    }
    Ok(())
}

#[cfg(test)]
#[path = "landlock_rules_tests.rs"]
mod tests;
