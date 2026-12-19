//! 拒绝名单随网络策略变的那一部分：`--net host`（不隔离网络）下 socket(2) 多放行哪些协议族
//! （IPv4、IPv6，加「路由」这一种 netlink），以及除了多拒一个 listen（单独在
//! seccomp_rules_listen_tests.rs）之外一条规则都不变。`--net deny` 的用例在
//! seccomp_rules_tests.rs（结构）和 seccomp_rules_bpf_tests.rs（语义）。

use seccompiler::{BpfProgram, SeccompAction};

use super::*;
use crate::bpf_test_vm::{run, Call};
use crate::seccomp_install::compile;
use crate::seccomp_x32::AUDIT_ARCH_X86_64;

/// 64 位参数高 32 位里随便填的值：协议族在内核里是 int，过滤器也只能看低 32 位。
const HIGH_GARBAGE: [u64; 3] = [0, 0x1_0000_0000, 0xffff_ffff_0000_0000];

/// 两种策略下都必须拒绝的协议族，协议填什么都一样：「未指定」、收发原始帧、内核加密接口、
/// 虚拟机通道、蓝牙、TIPC、RDS、近场通信、XDP。netlink 不在这里：它在不隔离网络时按协议分，单独测。
const NEVER_ALLOWED: &[(&str, i32)] = &[
    ("AF_UNSPEC", libc::AF_UNSPEC),
    ("AF_PACKET", libc::AF_PACKET),
    ("AF_ALG", libc::AF_ALG),
    ("AF_VSOCK", libc::AF_VSOCK),
    ("AF_BLUETOOTH", libc::AF_BLUETOOTH),
    ("AF_TIPC", libc::AF_TIPC),
    ("AF_RDS", libc::AF_RDS),
    ("AF_NFC", libc::AF_NFC),
    ("AF_XDP", libc::AF_XDP),
];

/// 不隔离网络时仍然拒绝的 netlink 协议（挑几个常见的）：用户态自用、socket 诊断、审计、防火墙、
/// 内核事件、通用 netlink。
const NETLINK_STILL_DENIED: &[(&str, i32)] = &[
    ("NETLINK_USERSOCK", libc::NETLINK_USERSOCK),
    ("NETLINK_SOCK_DIAG", libc::NETLINK_SOCK_DIAG),
    ("NETLINK_AUDIT", libc::NETLINK_AUDIT),
    ("NETLINK_NETFILTER", libc::NETLINK_NETFILTER),
    ("NETLINK_KOBJECT_UEVENT", libc::NETLINK_KOBJECT_UEVENT),
    ("NETLINK_GENERIC", libc::NETLINK_GENERIC),
];

fn program(net: NetPolicy) -> BpfProgram {
    let rules = eperm_rules(net).expect("规则表应能构造");
    compile(rules, SeccompAction::Errno(libc::EPERM as u32), "测试").expect("应能编译")
}

fn ret_eperm() -> u32 {
    libc::SECCOMP_RET_ERRNO | (libc::EPERM as u32 & libc::SECCOMP_RET_DATA)
}

/// 只给第 0 个参数（协议族），其余填 0。
fn verdict(prog: &BpfProgram, nr: i64, family: u64) -> u32 {
    run(prog, &Call::new(AUDIT_ARCH_X86_64, nr, &[family]))
}

/// socket(2) 的三个参数：协议族、类型（过滤器不看，填 0）、协议。
fn socket_verdict(prog: &BpfProgram, family: u64, protocol: u64) -> u32 {
    let args = [family, 0, protocol];
    run(prog, &Call::new(AUDIT_ARCH_X86_64, libc::SYS_socket, &args))
}

fn family_arg(family: i32) -> u64 {
    family as u32 as u64
}

fn protocol_arg(protocol: i32) -> u64 {
    protocol as u32 as u64
}

/// 一个 32 位比较条件：第 `arg` 个参数和 `value` 比。
fn cond(arg: u8, op: SeccompCmpOp, value: i32) -> SeccompCondition {
    let value = value as u32 as u64;
    SeccompCondition::new(arg, SeccompCmpArgLen::Dword, op, value).expect("条件合法")
}

/// 一条规则：第 0 个参数和 `families` 里的每一个都不相等。
fn not_in(families: &[i32]) -> SeccompRule {
    let conditions = families
        .iter()
        .map(|f| cond(0, SeccompCmpOp::Ne, *f))
        .collect();
    SeccompRule::new(conditions).expect("规则合法")
}

/// 一条规则：协议族是 netlink，且协议（第 2 个参数）和 `protocols` 里的每一个都不相等。
fn netlink_but_not(protocols: &[i32]) -> SeccompRule {
    let mut conditions = vec![cond(0, SeccompCmpOp::Eq, libc::AF_NETLINK)];
    conditions.extend(protocols.iter().map(|p| cond(2, SeccompCmpOp::Ne, *p)));
    SeccompRule::new(conditions).expect("规则合法")
}

fn numbers(table: &[(&str, i32)]) -> Vec<i32> {
    table.iter().map(|(_, family)| *family).collect()
}

#[test]
fn family_tables_are_as_documented() {
    assert_eq!(socket_families(NetPolicy::Deny), DENY_NET_SOCKET_FAMILIES);
    assert_eq!(socket_families(NetPolicy::Host), HOST_NET_SOCKET_FAMILIES);
    // 取值写死在这里，防止误用了别的平台的常量，也防止表被悄悄加长。
    assert_eq!((libc::AF_UNIX, libc::AF_INET), (1, 2));
    assert_eq!((libc::AF_INET6, libc::AF_NETLINK), (10, 16));
    assert_eq!(numbers(DENY_NET_SOCKET_FAMILIES), [1]);
    assert_eq!(numbers(HOST_NET_SOCKET_FAMILIES), [1, 2, 10]);
    // netlink：断网时一种都不放行，不隔离网络时只放行「路由」（协议号 0）。
    assert!(netlink_protocols(NetPolicy::Deny).is_empty());
    assert_eq!(numbers(netlink_protocols(NetPolicy::Host)), [0]);
    assert_eq!(libc::NETLINK_ROUTE, 0);
}

#[test]
fn an_empty_table_is_an_error() {
    let result = family_not_in_rule("socket", &[]);
    assert!(matches!(result, Err(SbxError::SeccompFailed(_))));
    let result = netlink_protocol_not_in_rule("socket", &[]);
    assert!(matches!(result, Err(SbxError::SeccompFailed(_))));
}

#[test]
fn deny_socket_rule_is_one_rule() {
    let map = eperm_rules(NetPolicy::Deny).expect("规则表应能构造");
    let rules = map.get(&libc::SYS_socket).expect("应有 socket 规则");
    assert_eq!(rules, &vec![not_in(&[libc::AF_UNIX])]);
}

#[test]
fn host_socket_rules_are_two_rules_joined_by_or() {
    // 第一条：协议族不在四个里——四个「不等于」必须在同一条规则里（「与」），拆开就成了「或」，
    // 任何族都会被拒。第二条：是 netlink 且协议不是「路由」。这两条反过来必须分开（「或」），
    // 合成一条的话不是全拒就是全放。
    let map = eperm_rules(NetPolicy::Host).expect("规则表应能构造");
    let rules = map.get(&libc::SYS_socket).expect("应有 socket 规则");
    let known = [
        libc::AF_UNIX,
        libc::AF_INET,
        libc::AF_INET6,
        libc::AF_NETLINK,
    ];
    let wrong_netlink = netlink_but_not(&[libc::NETLINK_ROUTE]);
    assert_eq!(rules, &vec![not_in(&known), wrong_netlink]);
}

#[test]
fn socketpair_rule_does_not_depend_on_net_policy() {
    for net in [NetPolicy::Deny, NetPolicy::Host] {
        let map = eperm_rules(net).expect("规则表应能构造");
        let rules = map.get(&libc::SYS_socketpair).expect("应有规则");
        assert_eq!(rules, &vec![not_in(&[libc::AF_UNIX])], "{net:?}");
    }
}

#[test]
fn host_and_deny_differ_only_in_the_socket_rule_and_listen() {
    let deny = eperm_rules(NetPolicy::Deny).expect("规则表应能构造");
    let host = eperm_rules(NetPolicy::Host).expect("规则表应能构造");
    // 不隔离网络时多管一个 listen，其余管的系统调用是同一批。
    let deny_keys: Vec<&i64> = deny.keys().collect();
    let host_keys: Vec<&i64> = host.keys().filter(|nr| **nr != libc::SYS_listen).collect();
    assert_eq!(
        deny_keys, host_keys,
        "除 listen 外两种策略管的系统调用应是同一批"
    );
    assert_eq!(host.len(), deny.len() + 1, "不隔离网络时应正好多管一个");
    for (nr, rules) in &deny {
        if *nr == libc::SYS_socket {
            assert_ne!(host.get(nr), Some(rules), "socket 的规则应不同");
        } else {
            assert_eq!(host.get(nr), Some(rules), "调用号 {nr} 的规则不该变");
        }
    }
}

#[test]
fn host_allows_unix_inet_inet6_sockets() {
    let prog = program(NetPolicy::Host);
    for (name, family) in HOST_NET_SOCKET_FAMILIES {
        for high in HIGH_GARBAGE {
            let got = verdict(&prog, libc::SYS_socket, high | family_arg(*family));
            assert_eq!(got, libc::SECCOMP_RET_ALLOW, "socket({name}) 应放行");
        }
    }
}

#[test]
fn host_allows_route_netlink_and_no_other_netlink_protocol() {
    let prog = program(NetPolicy::Host);
    let netlink = family_arg(libc::AF_NETLINK);
    let route = protocol_arg(libc::NETLINK_ROUTE);
    // 两个参数在内核里都是 int，高 32 位填什么都不算数。
    for high in HIGH_GARBAGE {
        let got = socket_verdict(&prog, high | netlink, high | route);
        assert_eq!(got, libc::SECCOMP_RET_ALLOW, "路由 netlink 应放行");
        for (name, protocol) in NETLINK_STILL_DENIED {
            let other = high | protocol_arg(*protocol);
            let got = socket_verdict(&prog, high | netlink, other);
            assert_eq!(got, ret_eperm(), "netlink 的 {name} 应被拒绝");
        }
    }
    // 没有对应协议的数也拒：名单是「只放行点名的」。
    for unknown in [1_u64, 31, 0x7fff_ffff, u64::from(u32::MAX)] {
        let got = socket_verdict(&prog, netlink, unknown);
        assert_eq!(got, ret_eperm(), "netlink 协议 {unknown:#x} 应被拒绝");
    }
}

#[test]
fn protocol_only_matters_for_netlink() {
    // 第二条规则只管 netlink：Unix、IPv4、IPv6 的协议参数填什么都不该被它拒。
    let prog = program(NetPolicy::Host);
    for (name, family) in HOST_NET_SOCKET_FAMILIES {
        for protocol in [1_u64, 6, 17, 255, u64::from(u32::MAX)] {
            let got = socket_verdict(&prog, family_arg(*family), protocol);
            assert_eq!(got, libc::SECCOMP_RET_ALLOW, "{name} 协议 {protocol}");
        }
    }
    // 反过来，不放行的协议族不会因为协议填了「路由」的号就过。
    let route = protocol_arg(libc::NETLINK_ROUTE);
    for (name, family) in NEVER_ALLOWED {
        let got = socket_verdict(&prog, family_arg(*family), route);
        assert_eq!(got, ret_eperm(), "socket({name}) 应被拒绝");
    }
}

#[test]
fn deny_still_allows_only_unix_sockets() {
    let prog = program(NetPolicy::Deny);
    let got = verdict(&prog, libc::SYS_socket, family_arg(libc::AF_UNIX));
    assert_eq!(got, libc::SECCOMP_RET_ALLOW, "socket(AF_UNIX) 应放行");
    for family in [libc::AF_INET, libc::AF_INET6] {
        let got = verdict(&prog, libc::SYS_socket, family_arg(family));
        assert_eq!(got, ret_eperm(), "断网时 socket({family}) 应被拒绝");
    }
    // 断网时 netlink 整个拒，协议是「路由」也一样。
    let netlink = family_arg(libc::AF_NETLINK);
    let got = socket_verdict(&prog, netlink, protocol_arg(libc::NETLINK_ROUTE));
    assert_eq!(got, ret_eperm(), "断网时路由 netlink 应被拒绝");
}

#[test]
fn other_families_are_denied_under_both_policies() {
    for net in [NetPolicy::Deny, NetPolicy::Host] {
        let prog = program(net);
        for (name, family) in NEVER_ALLOWED {
            for nr in [libc::SYS_socket, libc::SYS_socketpair] {
                let got = verdict(&prog, nr, family_arg(*family));
                assert_eq!(got, ret_eperm(), "{net:?} 下 {name}（{nr}）应被拒绝");
            }
        }
        // 没有对应协议族的数也一样：名单是「只放行点名的」，不是「拒绝点名的」。
        for unknown in [0x7fff_u64, u64::from(u32::MAX)] {
            let got = verdict(&prog, libc::SYS_socket, unknown);
            assert_eq!(got, ret_eperm(), "{net:?} 下 {unknown:#x} 应被拒绝");
        }
    }
}

#[test]
fn host_socketpair_still_allows_only_unix() {
    let prog = program(NetPolicy::Host);
    let unix = family_arg(libc::AF_UNIX);
    for high in HIGH_GARBAGE {
        let got = verdict(&prog, libc::SYS_socketpair, high | unix);
        assert_eq!(got, libc::SECCOMP_RET_ALLOW, "socketpair(AF_UNIX) 应放行");
    }
    for family in [libc::AF_INET, libc::AF_INET6, libc::AF_NETLINK] {
        let got = verdict(&prog, libc::SYS_socketpair, family_arg(family));
        assert_eq!(got, ret_eperm(), "socketpair({family}) 应被拒绝");
    }
}

#[test]
fn host_keeps_every_unconditional_denial() {
    let prog = program(NetPolicy::Host);
    for (name, nr) in UNCONDITIONAL_EPERM {
        let got = verdict(&prog, *nr, 0);
        assert_eq!(got, ret_eperm(), "不隔离网络时 {name} 仍应被拒绝");
    }
    // 新建网络命名空间也照旧不行。
    let got = verdict(&prog, libc::SYS_clone, family_arg(libc::CLONE_NEWNET));
    assert_eq!(got, ret_eperm(), "clone(CLONE_NEWNET) 仍应被拒绝");
}
