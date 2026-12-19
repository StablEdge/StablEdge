//! `inner` 子命令的集成测试：`--net host`（不隔离网络）。`--net deny` 的在 inner.rs。
//!
//! 直接跑 `inner`，不经过 bwrap，所以这里看的只是内层的两道：seccomp 放行了哪些协议族、
//! Landlock 还限不限制 TCP 连出去。监听和 bind 被拒的用例在 inner_net_listen.rs；网络命名空间
//! 那一道在 run_e2e_net.rs。
//!
//! 只用本机回环，不连外网。和 inner.rs 一样需要内核支持 Landlock。

#![cfg(all(target_os = "linux", target_arch = "x86_64"))]

mod support;

use std::process::{Command, Output};

use support::*;

fn run_host_net(program: &str, args: &[&str]) -> Output {
    sandbox_cmd_net(NET_HOST, NO_EXTRA, program, args)
        .output()
        .expect("启动 stabledge-sandbox 失败")
}

#[test]
fn tcp_and_udp_work_and_other_families_stay_denied() {
    require(PYTHON);
    let (listener, port) = loopback_listener();
    // 脚本依次：连测试进程在回环上开的监听口；建 UDP socket 并发一个包（对面
    // 没人收也算发出去了）；建 IPv6 socket（内核关掉 IPv6 时是 EAFNOSUPPORT，那不是过滤器
    // 拒绝的，放过）；建 Unix socket；最后确认收发原始帧的那个族照旧建不出来（netlink 在下一条）。
    // 脚本里的注释只用 ASCII：它经命令行参数传给 python，不依赖测试机的区域设置。
    let code = "\
import errno, socket, sys
port = int(sys.argv[1])
# outbound TCP
c = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
c.settimeout(5)
c.connect(('127.0.0.1', port))
c.sendall(b'ping')
c.close()
# UDP
u = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
u.sendto(b'x', ('127.0.0.1', port))
u.close()
# IPv6 (EAFNOSUPPORT means the kernel has it disabled)
try:
    socket.socket(socket.AF_INET6, socket.SOCK_STREAM).close()
except OSError as e:
    if e.errno != errno.EAFNOSUPPORT:
        sys.exit('AF_INET6: %r' % e)
socket.socket(socket.AF_UNIX, socket.SOCK_STREAM).close()
# raw frames are still denied
try:
    socket.socket(socket.AF_PACKET, socket.SOCK_RAW)
    sys.exit('AF_PACKET should be denied')
except PermissionError:
    pass
";
    let out = run_host_net(PYTHON, &["-c", code, port.as_str()]);
    assert_success(&out, "--net host 下 TCP、UDP 可用，其余协议族被拒");
    assert!(
        has_pending_connection(&listener),
        "沙箱里的脚本应已连上测试进程的监听口"
    );
}

#[test]
fn route_netlink_works_and_other_netlink_protocols_stay_denied() {
    // 不隔离网络时 netlink 只放行「路由」这一种（协议号 0）：列网卡的接口走的是它。其余协议照旧
    // 建不出来，这里试四种：15 内核事件、16 通用 netlink、9 审计、4 socket 诊断。
    require(PYTHON);
    let code = "\
import socket, sys
names = [name for _, name in socket.if_nameindex()]
if 'lo' not in names:
    sys.exit('no loopback in %r' % names)
socket.socket(socket.AF_NETLINK, socket.SOCK_RAW, 0).close()
for protocol in (15, 16, 9, 4):
    try:
        socket.socket(socket.AF_NETLINK, socket.SOCK_RAW, protocol)
        sys.exit('netlink protocol %d should be denied' % protocol)
    except PermissionError:
        pass
";
    let out = run_host_net(PYTHON, &["-c", code]);
    assert_success(&out, "--net host 下能列网卡，其余 netlink 协议被拒");
}

#[test]
fn other_netlink_denials_come_from_the_filter() {
    // 对照组：不进沙箱时普通用户建得出内核事件、通用 netlink 这两种 socket。这样上一条里它们被拒
    // 才说明是过滤器在起作用（AF_PACKET 没有权限本来就建不出，做不了对照）。
    require(PYTHON);
    let code = "\
import socket
for protocol in (15, 16):
    socket.socket(socket.AF_NETLINK, socket.SOCK_RAW, protocol).close()
";
    let out = Command::new(PYTHON)
        .args(["-c", code])
        .output()
        .expect("启动 python3 失败");
    assert_success(&out, "沙箱外建 netlink socket");
}

#[test]
fn route_netlink_is_denied_when_net_is_denied() {
    // 对照组：断网时 netlink 整个拒，「路由」也不例外。
    require(PYTHON);
    let code = "\
import socket, sys
try:
    socket.socket(socket.AF_NETLINK, socket.SOCK_RAW, 0)
    sys.exit('route netlink should be denied')
except PermissionError:
    pass
";
    let out = run_sandboxed(NO_EXTRA, PYTHON, &["-c", code]);
    assert_success(&out, "--net deny 下建不出 netlink socket");
}

#[test]
fn same_script_cannot_connect_when_net_is_denied() {
    // 对照组：同一个端口，断网时连 socket 都建不出来，监听口上没有连接进来。
    require(PYTHON);
    let (listener, port) = loopback_listener();
    let code = "\
import socket, sys
try:
    c = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
except PermissionError:
    sys.exit(0)
c.settimeout(5)
c.connect(('127.0.0.1', int(sys.argv[1])))
sys.exit('socket and connect should not both succeed')
";
    let out = run_sandboxed(NO_EXTRA, PYTHON, &["-c", code, port.as_str()]);
    assert_success(&out, "--net deny 下建不出 AF_INET socket");
    assert!(!has_pending_connection(&listener), "断网时不应有连接进来");
}

#[test]
fn local_names_resolve() {
    // glibc 解析域名时会先用「路由」netlink 看本机有哪些地址（带 AI_ADDRCONFIG 时靠它决定要不要
    // 返回 IPv6）。这里用 /etc/hosts 里的 localhost 试，带不带 AI_ADDRCONFIG 都试。
    require(PYTHON);
    let code = "\
import socket, sys
for flags in (0, socket.AI_ADDRCONFIG):
    try:
        found = socket.getaddrinfo('localhost', 80, type=socket.SOCK_STREAM, flags=flags)
    except OSError as e:
        sys.exit('getaddrinfo(flags=%d): %r' % (flags, e))
    if not found:
        sys.exit('getaddrinfo(flags=%d) returned nothing' % flags)
";
    let out = run_host_net(PYTHON, &["-c", code]);
    assert_success(&out, "--net host 下解析 localhost");
}

#[test]
fn conflicting_net_values_are_rejected() {
    for args in [
        ["inner", "--net", "deny", "--net", "host", "--", TRUE],
        ["inner", "--net", "host", "--net", "deny", "--", TRUE],
    ] {
        assert_failure(&run_raw(&args), 125, "SBX_ARGS_INVALID");
    }
}
