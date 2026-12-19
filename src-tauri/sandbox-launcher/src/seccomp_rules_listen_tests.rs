//! `--net host`（不隔离网络）下多拒的那一个系统调用：listen。为什么拒见 seccomp_rules_listen.rs 的
//! `HOST_NET_EPERM`。这里看表、它并进规则表以后的结构和编出来的过滤器怎么判；真进程里的表现在
//! tests/inner_net_listen.rs。

use seccompiler::{BpfProgram, SeccompAction};

use super::*;
use crate::bpf_test_vm::{run, Call};
use crate::seccomp_install::compile;
use crate::seccomp_rules::eperm_rules;
use crate::seccomp_x32::AUDIT_ARCH_X86_64;

/// listen(2) 的两个参数：描述符、排队长度。过滤器哪个都不看，这里各填几种。
const LISTEN_ARGS: [[u64; 2]; 4] = [
    [0, 0],
    [3, 128],
    [0xffff_ffff, 0xffff_ffff],
    [0xffff_ffff_0000_0003, 1],
];

fn program(net: NetPolicy) -> BpfProgram {
    let rules = eperm_rules(net).expect("规则表应能构造");
    compile(rules, SeccompAction::Errno(libc::EPERM as u32), "测试").expect("应能编译")
}

fn ret_eperm() -> u32 {
    libc::SECCOMP_RET_ERRNO | (libc::EPERM as u32 & libc::SECCOMP_RET_DATA)
}

fn verdict(prog: &BpfProgram, nr: i64, args: &[u64]) -> u32 {
    run(prog, &Call::new(AUDIT_ARCH_X86_64, nr, args))
}

#[test]
fn tables_are_as_documented() {
    assert!(net_eperm_calls(NetPolicy::Deny).is_empty());
    assert_eq!(net_eperm_calls(NetPolicy::Host), HOST_NET_EPERM);
    // 调用号写死在这里（x86_64 的 listen 是 50），防止表被悄悄加长或者换成别的调用。
    let numbers: Vec<i64> = HOST_NET_EPERM.iter().map(|(_, nr)| *nr).collect();
    assert_eq!(numbers, [50]);
    assert_eq!(libc::SYS_listen, 50);
}

#[test]
fn host_rule_for_listen_has_no_condition() {
    // 值为空表示无条件命中：不看描述符，也就不分 TCP 还是 Unix socket。
    let host = eperm_rules(NetPolicy::Host).expect("规则表应能构造");
    assert_eq!(host.get(&libc::SYS_listen), Some(&Vec::new()));
    let deny = eperm_rules(NetPolicy::Deny).expect("规则表应能构造");
    assert!(!deny.contains_key(&libc::SYS_listen));
}

#[test]
fn host_denies_listen_whatever_the_arguments() {
    let prog = program(NetPolicy::Host);
    for args in LISTEN_ARGS {
        let got = verdict(&prog, libc::SYS_listen, &args);
        assert_eq!(got, ret_eperm(), "不隔离网络时 listen{args:?} 应被拒绝");
    }
}

#[test]
fn deny_still_allows_listen() {
    // 断网时只建得出 Unix socket，网络命名空间也是沙箱自己的，监听不用拦。
    let prog = program(NetPolicy::Deny);
    for args in LISTEN_ARGS {
        let got = verdict(&prog, libc::SYS_listen, &args);
        assert_eq!(got, libc::SECCOMP_RET_ALLOW, "断网时 listen{args:?} 应放行");
    }
}

#[test]
fn host_leaves_the_other_socket_calls_alone() {
    // 只拒 listen 这一个：连出去、收发、bind、accept 过滤器都不管（TCP 的 bind 归 Landlock；
    // 没有监听口，accept 也就无从返回）。
    let prog = program(NetPolicy::Host);
    let calls = [
        ("connect", libc::SYS_connect),
        ("bind", libc::SYS_bind),
        ("accept", libc::SYS_accept),
        ("accept4", libc::SYS_accept4),
        ("sendto", libc::SYS_sendto),
        ("recvfrom", libc::SYS_recvfrom),
        ("getsockname", libc::SYS_getsockname),
    ];
    for (name, nr) in calls {
        let got = verdict(&prog, nr, &[3, 0, 0]);
        assert_eq!(got, libc::SECCOMP_RET_ALLOW, "不隔离网络时 {name} 应放行");
    }
}
