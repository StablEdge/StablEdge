//! 过滤器 2、3 的规则表（纯函数，只返回数据，安装在 seccomp_install.rs）。
//!
//! 策略是「默认放行、命中拒绝」：沙箱里跑的是任意 Python / Node 程序，白名单
//! 维护不起；这里只拦提权、逃逸、跨进程窥探和改系统状态的调用。文件和网络
//! 的访问控制交给 Landlock 和外层命名空间。

use std::collections::BTreeMap;

use seccompiler::{SeccompCmpArgLen, SeccompCmpOp, SeccompCondition, SeccompRule};

use crate::args::NetPolicy;
use crate::error::SbxError;
use crate::seccomp_rules_listen::net_eperm_calls;

/// 系统调用号到规则的映射；值为空表示无条件命中，多条规则之间是「或」。
pub type RuleMap = BTreeMap<i64, Vec<SeccompRule>>;

/// ioctl 命令号（asm-generic/ioctls.h，x86_64 与之相同）。自己写死而不用
/// `libc::TIOCSTI`：它在 glibc 和 musl 目标上的类型不同，写死更稳。
/// TIOCSTI 往终端输入队列里塞字符，可以在沙箱外的 shell 里「替用户敲命令」。
pub const TIOCSTI: u64 = 0x5412;
/// TIOCLINUX 的子命令能读写虚拟控制台内容。
pub const TIOCLINUX: u64 = 0x541C;
/// TIOCSETD 换终端的行规程：会按需加载对应的内核模块，而少有人用的行规程驱动
/// 历史上多次出过内核漏洞。和 TIOCSTI 一样，libc 里的类型随目标变，这里写死。
pub const TIOCSETD: u64 = 0x5423;

/// personality 只放行这两个参数值：`PER_LINUX`（0，默认值）和「只查询不修改」（全 1）。
/// 其余取值会改变之后 exec 的程序的内存布局，比如 ADDR_NO_RANDOMIZE 关掉地址随机化、
/// READ_IMPLIES_EXEC 让可读内存都可执行，都是利用漏洞时常用的铺垫。
pub const PERSONALITY_DEFAULT: u64 = 0;
pub const PERSONALITY_QUERY: u64 = 0xffff_ffff;

/// open_tree_attr（新挂载 API，内核 6.15 起）的 x86_64 调用号。锁定的 libc 0.2.191 还没有
/// `SYS_open_tree_attr`，所以写死：取自内核 arch/x86/entry/syscalls/syscall_64.tbl
/// 的「467 common open_tree_attr」一行（2026-11-20 核对主线）。升级 libc 后换成 libc 常量。
/// 老内核上这个号还没分配，本来返回 ENOSYS，过滤器让它改返回 EPERM，没有副作用。
pub const SYS_OPEN_TREE_ATTR: i64 = 467;

/// 只在第 0 个参数（目标进程号）不为 0 时返回 EPERM 的系统调用：移动内存页在 NUMA
/// 节点间的位置。指定别的进程属于跨进程操作，要拦；进程号为 0 表示调用者自己
/// （move_pages(2)、migrate_pages(2) 手册页的约定），查询自己的内存页在哪个节点就是这样调，
/// 要放行。代价：填自己真实进程号的调用也会被拒，seccomp 分不出那是不是自己。
/// 故意不拦 mbind / set_mempolicy / get_mempolicy：它们只作用于调用者自己，
/// 数值计算库（OpenMP 运行时、BLAS 一类）会用，拦了可能弄坏 Skill 里的 numpy 一类程序。
pub const CROSS_PROCESS_PAGE_CALLS: &[(&str, i64)] = &[
    ("migrate_pages", libc::SYS_migrate_pages),
    ("move_pages", libc::SYS_move_pages),
];

/// 无条件返回 EPERM 的系统调用。调用号除 `SYS_OPEN_TREE_ATTR` 外都来自 libc 的 x86_64 常量。
pub const UNCONDITIONAL_EPERM: &[(&str, i64)] = &[
    // 调试 / 读写其他进程内存、偷其他进程的描述符
    ("ptrace", libc::SYS_ptrace),
    ("process_vm_readv", libc::SYS_process_vm_readv),
    ("process_vm_writev", libc::SYS_process_vm_writev),
    ("kcmp", libc::SYS_kcmp),
    ("pidfd_getfd", libc::SYS_pidfd_getfd),
    // 挂载与根目录（旧接口和新挂载 API 都要拦）
    ("mount", libc::SYS_mount),
    ("umount2", libc::SYS_umount2),
    ("pivot_root", libc::SYS_pivot_root),
    ("chroot", libc::SYS_chroot),
    ("move_mount", libc::SYS_move_mount),
    ("open_tree", libc::SYS_open_tree),
    ("open_tree_attr", SYS_OPEN_TREE_ATTR),
    ("fsopen", libc::SYS_fsopen),
    ("fsconfig", libc::SYS_fsconfig),
    ("fsmount", libc::SYS_fsmount),
    ("fspick", libc::SYS_fspick),
    ("mount_setattr", libc::SYS_mount_setattr),
    // 命名空间：新建用户命名空间是常见的内核提权入口
    ("unshare", libc::SYS_unshare),
    ("setns", libc::SYS_setns),
    // 内核攻击面大、沙箱程序用不到的子系统
    ("bpf", libc::SYS_bpf),
    ("perf_event_open", libc::SYS_perf_event_open),
    ("userfaultfd", libc::SYS_userfaultfd),
    ("keyctl", libc::SYS_keyctl),
    ("add_key", libc::SYS_add_key),
    ("request_key", libc::SYS_request_key),
    // io_uring 的操作不经过 seccomp，等于给其他规则开了后门
    ("io_uring_setup", libc::SYS_io_uring_setup),
    ("io_uring_enter", libc::SYS_io_uring_enter),
    ("io_uring_register", libc::SYS_io_uring_register),
    // 内核模块与重启
    ("kexec_load", libc::SYS_kexec_load),
    ("kexec_file_load", libc::SYS_kexec_file_load),
    ("init_module", libc::SYS_init_module),
    ("finit_module", libc::SYS_finit_module),
    ("delete_module", libc::SYS_delete_module),
    ("reboot", libc::SYS_reboot),
    // 改系统状态
    ("swapon", libc::SYS_swapon),
    ("swapoff", libc::SYS_swapoff),
    ("acct", libc::SYS_acct),
    ("quotactl", libc::SYS_quotactl),
    ("quotactl_fd", libc::SYS_quotactl_fd),
    ("iopl", libc::SYS_iopl),
    ("ioperm", libc::SYS_ioperm),
    ("settimeofday", libc::SYS_settimeofday),
    ("clock_settime", libc::SYS_clock_settime),
    ("clock_adjtime", libc::SYS_clock_adjtime),
    ("adjtimex", libc::SYS_adjtimex),
    // 按文件句柄打开可以绕过路径检查（Landlock 按路径层级判定）
    ("open_by_handle_at", libc::SYS_open_by_handle_at),
    ("name_to_handle_at", libc::SYS_name_to_handle_at),
    ("syslog", libc::SYS_syslog),
    // 过时接口，现代程序不用，却是历来的内核漏洞入口：uselib 加载 a.out 格式的库，
    // modify_ldt 改本进程的局部描述符表（只有 Wine 跑 16 位程序一类才用）。
    ("uselib", libc::SYS_uselib),
    ("modify_ldt", libc::SYS_modify_ldt),
];

/// `--net deny` 下 socket(2) 放行的协议族：只有 AF_UNIX（进程间通信要用）。
pub const DENY_NET_SOCKET_FAMILIES: &[(&str, i32)] = &[("AF_UNIX", libc::AF_UNIX)];

/// `--net host` 下 socket(2) 不看协议就放行的协议族：再加 IPv4、IPv6，不分 TCP 还是 UDP。
/// 其余协议族照旧拒绝：那不是在筛网络流量，而是不让目标程序碰用不到、历来漏洞又多的内核
/// 子系统（AF_PACKET、AF_ALG、AF_VSOCK、蓝牙、TIPC 一类）。AF_NETLINK 不在这张表里：它只放行
/// 点名的协议，见 `HOST_NET_NETLINK_PROTOCOLS`。
pub const HOST_NET_SOCKET_FAMILIES: &[(&str, i32)] = &[
    ("AF_UNIX", libc::AF_UNIX),
    ("AF_INET", libc::AF_INET),
    ("AF_INET6", libc::AF_INET6),
];

/// `--net host` 下 AF_NETLINK 放行的协议：只有「路由」（用户 2026-11-21 定：不隔离网络时联网
/// 不另加限制）。列网卡和地址的接口（getifaddrs、Python 的 socket.if_nameindex、Node 的
/// os.networkInterfaces）走的是它，glibc 解析域名前看本机有哪些地址也走它。放行的只是「建得出
/// 这个 socket」：沙箱里的进程对宿主的网络没有 CAP_NET_ADMIN，经它只能查，改网卡、地址、路由
/// 仍由内核拒绝。netlink 的其余协议（审计、内核事件、通用 netlink、防火墙、socket 诊断等）
/// 照旧拒绝。`--net deny` 下 netlink 整个拒绝，不看这张表。
pub const HOST_NET_NETLINK_PROTOCOLS: &[(&str, i32)] = &[("NETLINK_ROUTE", libc::NETLINK_ROUTE)];

/// socket(2) 的协议是第 2 个参数（从 0 数：协议族、类型、协议）。
const SOCKET_PROTOCOL_ARG: u8 = 2;

/// 各网络策略下 socket(2) 不看协议就放行的协议族。
pub fn socket_families(net: NetPolicy) -> &'static [(&'static str, i32)] {
    match net {
        NetPolicy::Deny => DENY_NET_SOCKET_FAMILIES,
        NetPolicy::Host => HOST_NET_SOCKET_FAMILIES,
    }
}

/// 各网络策略下 AF_NETLINK 放行的协议；空表示 netlink 整个拒绝。
pub fn netlink_protocols(net: NetPolicy) -> &'static [(&'static str, i32)] {
    match net {
        NetPolicy::Deny => &[],
        NetPolicy::Host => HOST_NET_NETLINK_PROTOCOLS,
    }
}

/// clone 第 0 个参数里新建命名空间的标志。
pub const CLONE_NAMESPACE_FLAGS: &[(&str, i32)] = &[
    ("CLONE_NEWNS", libc::CLONE_NEWNS),
    ("CLONE_NEWCGROUP", libc::CLONE_NEWCGROUP),
    ("CLONE_NEWUTS", libc::CLONE_NEWUTS),
    ("CLONE_NEWIPC", libc::CLONE_NEWIPC),
    ("CLONE_NEWUSER", libc::CLONE_NEWUSER),
    ("CLONE_NEWPID", libc::CLONE_NEWPID),
    ("CLONE_NEWNET", libc::CLONE_NEWNET),
];

fn backend(stage: &str, err: impl std::fmt::Display) -> SbxError {
    SbxError::SeccompFailed(format!("构造 {stage} 规则失败：{err}"))
}

/// 一个 32 位比较条件。
fn dword_cond(
    stage: &str,
    arg: u8,
    op: SeccompCmpOp,
    value: u64,
) -> Result<SeccompCondition, SbxError> {
    SeccompCondition::new(arg, SeccompCmpArgLen::Dword, op, value).map_err(|e| backend(stage, e))
}

/// 一条只有一个 32 位比较条件的规则。
fn dword_rule(stage: &str, arg: u8, op: SeccompCmpOp, value: u64) -> Result<SeccompRule, SbxError> {
    let cond = dword_cond(stage, arg, op, value)?;
    SeccompRule::new(vec![cond]).map_err(|e| backend(stage, e))
}

/// 一条「第 0 个参数（协议族，int，按 32 位比较）不在 `allowed` 里」的规则。每个放行的族一个
/// 「不等于」条件，都放在同一条规则里（「与」）：拆成几条规则就成了「或」，任何族都至少和
/// 其中一个不等，会全部拒绝（和 personality 那条同理）。`allowed` 为空说明表写错了，直接报错：
/// 不能让「一个条件都没有」被当成无条件命中或者从不命中，哪一种都不是本意。
fn family_not_in_rule(stage: &str, allowed: &[(&str, i32)]) -> Result<SeccompRule, SbxError> {
    if allowed.is_empty() {
        return Err(SbxError::SeccompFailed(format!(
            "{stage} 的放行协议族表是空的"
        )));
    }
    let mut conditions = Vec::with_capacity(allowed.len());
    for (_, family) in allowed {
        let family = *family as u32 as u64;
        conditions.push(dword_cond(stage, 0, SeccompCmpOp::Ne, family)?);
    }
    SeccompRule::new(conditions).map_err(|e| backend(stage, e))
}

/// 一条「协议族是 netlink，且协议（int，按 32 位比较）不在 `allowed` 里」的规则。它和
/// `family_not_in_rule` 的那条必须是两条规则（「或」）：那条管「协议族不在表里」，这条管
/// 「是 netlink 但协议不对」。写进同一条就成了「与」，不是全拒就是全放。`allowed` 为空同样直接
/// 报错：netlink 整个拒绝时不该调到这里，由调用方不把 AF_NETLINK 放进协议族表来表达。
fn netlink_protocol_not_in_rule(
    stage: &str,
    allowed: &[(&str, i32)],
) -> Result<SeccompRule, SbxError> {
    if allowed.is_empty() {
        return Err(SbxError::SeccompFailed(format!(
            "{stage} 的 netlink 放行协议表是空的"
        )));
    }
    let netlink = libc::AF_NETLINK as u32 as u64;
    let mut conditions = Vec::with_capacity(allowed.len() + 1);
    conditions.push(dword_cond(stage, 0, SeccompCmpOp::Eq, netlink)?);
    for (_, protocol) in allowed {
        let protocol = *protocol as u32 as u64;
        let other = dword_cond(stage, SOCKET_PROTOCOL_ARG, SeccompCmpOp::Ne, protocol)?;
        conditions.push(other);
    }
    SeccompRule::new(conditions).map_err(|e| backend(stage, e))
}

/// socket(2) 的拒绝规则（规则之间是「或」）。断网时一条：协议族不是 AF_UNIX。不隔离网络时两条：
/// 协议族不在「Unix、IPv4、IPv6、netlink」里；或者是 netlink 但协议不是「路由」。
pub fn socket_rules(net: NetPolicy) -> Result<Vec<SeccompRule>, SbxError> {
    let stage = "socket";
    let mut families = socket_families(net).to_vec();
    let protocols = netlink_protocols(net);
    if protocols.is_empty() {
        return Ok(vec![family_not_in_rule(stage, &families)?]);
    }
    families.push(("AF_NETLINK", libc::AF_NETLINK));
    Ok(vec![
        family_not_in_rule(stage, &families)?,
        netlink_protocol_not_in_rule(stage, protocols)?,
    ])
}

/// 插入一项；同一个调用号出现两次说明表写错了（后者会覆盖前者，语义就变了）。
fn insert(map: &mut RuleMap, name: &str, nr: i64, rules: Vec<SeccompRule>) -> Result<(), SbxError> {
    if map.insert(nr, rules).is_some() {
        return Err(SbxError::SeccompFailed(format!(
            "规则表里 {name}（{nr}）重复"
        )));
    }
    Ok(())
}

/// 过滤器 2：命中返回 ERRNO(ENOSYS)。
///
/// clone3 的标志放在用户态结构体里，seccomp 只能看到指针，没法像 clone 那样
/// 检查命名空间标志，只能整体拒绝。返回 ENOSYS 而不是 EPERM：glibc 看到
/// ENOSYS 会当成内核太老，自动退回用 clone，线程和子进程照常能建。
pub fn enosys_rules() -> Result<RuleMap, SbxError> {
    let mut map = RuleMap::new();
    insert(&mut map, "clone3", libc::SYS_clone3, Vec::new())?;
    Ok(map)
}

/// 过滤器 3：命中返回 ERRNO(EPERM)。
pub fn eperm_rules(net: NetPolicy) -> Result<RuleMap, SbxError> {
    let mut map = RuleMap::new();
    for (name, nr) in UNCONDITIONAL_EPERM {
        insert(&mut map, name, *nr, Vec::new())?;
    }

    // clone：带任一新建命名空间标志就拒绝。seccompiler 没有「按位与后不等于 0」，
    // 所以每个标志位一条规则（MaskedEq(位) == 位），同一调用的多条规则是「或」。
    // 内核只取 clone 标志的低 32 位，按 32 位比较不会漏。
    let mut clone_rules = Vec::with_capacity(CLONE_NAMESPACE_FLAGS.len());
    for (_, flag) in CLONE_NAMESPACE_FLAGS {
        let bit = *flag as u32 as u64;
        clone_rules.push(dword_rule("clone", 0, SeccompCmpOp::MaskedEq(bit), bit)?);
    }
    insert(&mut map, "clone", libc::SYS_clone, clone_rules)?;

    // ioctl：拒绝 TIOCSTI / TIOCLINUX / TIOCSETD。比较宽度必须是 32 位：ioctl 的 cmd
    // 参数在内核里是 unsigned int，只看低 32 位；按 64 位比较的话，调用方在高 32 位
    // 随便填点东西就能让「等于」不成立，而内核照样执行这个命令。
    let ioctl_rules = vec![
        dword_rule("ioctl", 1, SeccompCmpOp::Eq, TIOCSTI)?,
        dword_rule("ioctl", 1, SeccompCmpOp::Eq, TIOCLINUX)?,
        dword_rule("ioctl", 1, SeccompCmpOp::Eq, TIOCSETD)?,
    ];
    insert(&mut map, "ioctl", libc::SYS_ioctl, ioctl_rules)?;

    // migrate_pages / move_pages：目标进程号（第 0 个参数，int，按 32 位比较）不为 0 就拒绝。
    for (name, nr) in CROSS_PROCESS_PAGE_CALLS {
        let other_process = dword_rule(name, 0, SeccompCmpOp::Ne, 0)?;
        insert(&mut map, name, *nr, vec![other_process])?;
    }

    // personality：一条规则里两个条件是「与」，即「既不是 0 也不是查询」才拒绝。
    // 不能拆成两条规则：规则之间是「或」，任何值都至少和其中一个不等，会全部拒绝。
    // 参数在内核里是 unsigned int，按 32 位比较。
    let personality_rule = SeccompRule::new(vec![
        dword_cond("personality", 0, SeccompCmpOp::Ne, PERSONALITY_DEFAULT)?,
        dword_cond("personality", 0, SeccompCmpOp::Ne, PERSONALITY_QUERY)?,
    ])
    .map_err(|e| backend("personality", e))?;
    insert(
        &mut map,
        "personality",
        libc::SYS_personality,
        vec![personality_rule],
    )?;

    // socket：协议族不在放行表里就拒绝。
    // 断网时只放行 AF_UNIX，是 Landlock 网络规则之外的第二道：Landlock 只管 TCP，管不到
    // UDP、原始套接字和 netlink。不隔离网络时多放行 IPv4、IPv6 和「路由」这一种 netlink，见
    // socket_rules。domain、protocol 两个参数都是 int，按 32 位比较。
    insert(&mut map, "socket", libc::SYS_socket, socket_rules(net)?)?;

    // socketpair：两种策略下都只放行 AF_UNIX。AF_INET 等协议族本来就不支持 socketpair
    // （返回 EOPNOTSUPP），放行了也没有程序用得上；统一拒绝是不依赖各协议族自己的实现。
    let socketpair_rule = family_not_in_rule("socketpair", DENY_NET_SOCKET_FAMILIES)?;
    insert(
        &mut map,
        "socketpair",
        libc::SYS_socketpair,
        vec![socketpair_rule],
    )?;

    // 随网络策略另加的无条件拒绝：不隔离网络时是 listen，见 seccomp_rules_listen.rs。
    for (name, nr) in net_eperm_calls(net) {
        insert(&mut map, name, *nr, Vec::new())?;
    }
    Ok(map)
}

#[cfg(test)]
#[path = "seccomp_rules_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "seccomp_rules_bpf_tests.rs"]
mod bpf_tests;

#[cfg(test)]
#[path = "seccomp_rules_net_tests.rs"]
mod net_tests;
