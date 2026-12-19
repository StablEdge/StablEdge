//! 过滤器 3 里随网络策略另外无条件拒绝的系统调用（纯数据；并进规则表在 seccomp_rules.rs 的
//! `eperm_rules`）。

use crate::args::NetPolicy;

/// `--net host` 下另外无条件拒绝的系统调用：listen(2)。不隔离网络时沙箱和宿主共用网络命名空间，
/// 目标程序一旦能监听，就能把宿主上别的程序刚放掉的回环端口接过去，收到本该发给那个程序的请求
/// （宿主发给自己辅助进程的请求带口令）。Landlock 只管得住「指定端口去 bind」，管不住不 bind
/// 直接 listen：内核会自动分一个临时端口（2026-11-23 在内核 6.8 上实测）。所以在这里整个拒掉。
/// 代价：过滤器只看得到描述符号，分不出 socket 的种类，Unix socket 的监听也一起拒了。
/// `--net deny` 下不拒：那时只建得出 Unix socket，网络命名空间也是沙箱自己的。
pub const HOST_NET_EPERM: &[(&str, i64)] = &[("listen", libc::SYS_listen)];

/// 各网络策略下另外无条件拒绝的系统调用。
pub fn net_eperm_calls(net: NetPolicy) -> &'static [(&'static str, i64)] {
    match net {
        NetPolicy::Deny => &[],
        NetPolicy::Host => HOST_NET_EPERM,
    }
}

#[cfg(test)]
#[path = "seccomp_rules_listen_tests.rs"]
mod tests;
