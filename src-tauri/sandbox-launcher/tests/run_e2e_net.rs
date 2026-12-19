//! `run` 子命令的端到端测试（网络）：`--net host`（不隔离网络）真的经过 bwrap 以后是什么样。
//! 运行前提和方式与 run_e2e.rs 相同（被测二进制从 STABLEDGE_SBX_E2E_BIN 读，全部用例默认忽略）：
//!
//! ```text
//! STABLEDGE_SBX_E2E_BIN=<路径> cargo test --test run_e2e_net -- --ignored
//! ```
//!
//! 只用本机回环和本机的 Unix socket，不连外网。`--net deny` 下的隔离在 run_e2e.rs 和
//! run_e2e_isolation.rs；这里每条都带一个断网的对照，或者只看不隔离网络时还剩下哪几道。

#![cfg(all(target_os = "linux", target_arch = "x86_64"))]

mod support;

use std::collections::BTreeMap;
use std::fs;
use std::os::linux::net::SocketAddrExt;
use std::os::unix::net::{SocketAddr, UnixListener, UnixStream};
use std::path::Path;
use std::process::Output;

use support::e2e::*;
use support::*;

/// Landlock 从这一代起有作用域限制（内核 6.12）：沙箱里连不上沙箱外建的抽象 Unix socket。
const LANDLOCK_ABI_WITH_SCOPES: u32 = 6;

/// 要比较的命名空间（/proc/self/ns 下的名字）。
const NAMESPACES: [&str; 6] = ["net", "pid", "mnt", "ipc", "uts", "user"];
const NET_NAMESPACE: &str = "net";

/// 脚本在建不出 AF_INET socket 时用的退出码，和别的失败（python 默认是 1）分开。
const EXIT_NO_INET_SOCKET: i32 = 7;

/// 连回环上的一个 TCP 端口并发几个字节。脚本经命令行参数传给 python，注释只用 ASCII。
const TCP_CONNECT: &str = "\
import socket, sys
try:
    c = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
except PermissionError:
    sys.exit(int(sys.argv[2]))
c.settimeout(5)
c.connect(('127.0.0.1', int(sys.argv[1])))
c.sendall(b'ping')
";

/// 打印点名的几个命名空间：每行 `<名字> <链接内容>`。
const PRINT_NAMESPACES: &str = "\
import os, sys
for name in sys.argv[1:]:
    print(name, os.readlink('/proc/self/ns/' + name))
";

/// 连一个 Unix socket，结果必须正好是 `want`：`OK` 表示连上了，否则是 errno 的名字。
const UNIX_CONNECT: &str = r#"
import errno, socket, sys
addr, want = sys.argv[1], sys.argv[2]
if sys.argv[3] == 'abstract':
    addr = '\0' + addr
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
try:
    s.connect(addr)
    got = 'OK'
except OSError as e:
    got = errno.errorcode.get(e.errno, str(e.errno))
if got != want:
    sys.exit('want %s, got %s' % (want, got))
"#;

/// 用 /etc/hosts 里的 localhost 试域名解析，带不带 AI_ADDRCONFIG 都试。
const RESOLVE_LOCALHOST: &str = "\
import socket, sys
for flags in (0, socket.AI_ADDRCONFIG):
    try:
        found = socket.getaddrinfo('localhost', 80, type=socket.SOCK_STREAM, flags=flags)
    except OSError as e:
        sys.exit('getaddrinfo(flags=%d): %r' % (flags, e))
    if not found:
        sys.exit('getaddrinfo(flags=%d) returned nothing' % flags)
";

/// 共用宿主的网络，但对它没有任何特权：capability 两个集合都是空的，原始 socket 建不出来。
/// 协议族是 AF_INET，过滤器放行，拒绝它的是内核（建原始 socket 要对这个网络命名空间有
/// CAP_NET_RAW，沙箱在自己的用户命名空间里，对宿主的网络命名空间没有）。
const NO_NET_PRIVILEGE: &str = "\
import socket, sys
for line in open('/proc/self/status'):
    key, _, value = line.partition(':')
    if key in ('CapEff', 'CapBnd') and int(value, 16) != 0:
        sys.exit('%s should be empty, got %s' % (key, value.strip()))
try:
    socket.socket(socket.AF_INET, socket.SOCK_RAW, socket.IPPROTO_ICMP)
    sys.exit('raw ICMP socket should be denied')
except PermissionError:
    pass
";

/// 能查不能改：列网卡成功（走「路由」netlink），改网络配置的两条路都被内核拒绝。两个「改」都是把
/// 回环网卡现在的状态原样写回去：内核先查权限，没有就直接拒；万一哪天真放过去了，网卡状态也
/// 不会变，不会把测试机的网络弄坏。
/// 0x8913 / 0x8914 是 SIOCGIFFLAGS / SIOCSIFFLAGS；第二段发的是 RTM_SETLINK（19），改动掩码为 0，
/// 要求回执（NLM_F_REQUEST | NLM_F_ACK = 5），回执应是 NLMSG_ERROR（2）带 -EPERM。
const LIST_BUT_NOT_CHANGE_INTERFACES: &str = "\
import errno, fcntl, socket, struct, sys
names = [name for _, name in socket.if_nameindex()]
if 'lo' not in names:
    sys.exit('no loopback in %r' % names)
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
flags = fcntl.ioctl(s, 0x8913, struct.pack('16sH22x', b'lo', 0))
try:
    fcntl.ioctl(s, 0x8914, flags)
    sys.exit('SIOCSIFFLAGS should be denied')
except PermissionError:
    pass
n = socket.socket(socket.AF_NETLINK, socket.SOCK_RAW, 0)
n.settimeout(5)
n.bind((0, 0))
body = struct.pack('=BxHiII', 0, 0, socket.if_nametoindex('lo'), 0, 0)
n.send(struct.pack('=IHHII', 16 + len(body), 19, 5, 1, 0) + body)
kind, err = struct.unpack_from('=4xH10xi', n.recv(4096))
if kind != 2 or err != -errno.EPERM:
    sys.exit('RTM_SETLINK: message type %d, error %d' % (kind, err))
";

fn require_e2e() {
    let _ = e2e_bin();
    require(BWRAP);
    require(PYTHON);
}

fn utf8(path: &Path) -> &str {
    path.to_str().expect("测试路径应是 UTF-8")
}

/// 在沙箱里跑 python，`--net` 的值由调用方给。
fn python_with_net(env: &E2eEnv, net: &str, args: &[&str]) -> Output {
    env.command_net(net, NO_EXTRA, PYTHON, args)
        .output()
        .expect("启动被测 stabledge-sandbox 失败")
}

fn host_namespace(name: &str) -> String {
    let link = fs::read_link(format!("/proc/self/ns/{name}")).expect("读宿主的命名空间链接");
    link.to_string_lossy().into_owned()
}

fn sandbox_namespaces(env: &E2eEnv, net: &str) -> BTreeMap<String, String> {
    let mut args = vec!["-c", PRINT_NAMESPACES];
    args.extend(NAMESPACES);
    let out = python_with_net(env, net, &args);
    assert_success(&out, "沙箱里读 /proc/self/ns");
    stdout_text(&out)
        .lines()
        .filter_map(|line| line.split_once(' '))
        .map(|(name, link)| (name.to_string(), link.to_string()))
        .collect()
}

/// 沙箱和宿主共用的命名空间应当正好是 `shared` 里那几个。
fn assert_shared_namespaces(net: &str, shared: &[&str]) {
    let env = E2eEnv::new("e2e-net-ns");
    let inside = sandbox_namespaces(&env, net);
    for name in NAMESPACES {
        let link = inside
            .get(name)
            .unwrap_or_else(|| panic!("--net {net}：脚本没有打印 {name}"));
        let same = *link == host_namespace(name);
        assert_eq!(
            same,
            shared.contains(&name),
            "--net {net}：{name} 命名空间和宿主{}同一个，沙箱里是 {link}",
            if same { "是" } else { "不是" }
        );
    }
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn host_net_reaches_a_port_on_host_loopback() {
    require_e2e();
    let env = E2eEnv::new("e2e-net-tcp");
    let (listener, port) = loopback_listener();
    let no_socket = EXIT_NO_INET_SOCKET.to_string();
    let args = ["-c", TCP_CONNECT, port.as_str(), no_socket.as_str()];

    // 对照组先跑：断网时连 socket 都建不出来，监听口上没有连接进来。
    let out = python_with_net(&env, NET_DENY, &args);
    assert_eq!(
        out.status.code(),
        Some(EXIT_NO_INET_SOCKET),
        "--net deny 下应建不出 AF_INET socket，stderr: {}",
        stderr_text(&out)
    );
    assert!(!has_pending_connection(&listener), "断网时不应有连接进来");

    let out = python_with_net(&env, NET_HOST, &args);
    assert_success(&out, "--net host 下连宿主回环上的端口");
    assert!(
        has_pending_connection(&listener),
        "沙箱里的脚本应已连上测试进程的监听口"
    );
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn host_net_shares_only_the_network_namespace() {
    require_e2e();
    // 不隔离网络只少建一个网络命名空间，其余五个照旧是沙箱自己的。
    assert_shared_namespaces(NET_HOST, &[NET_NAMESPACE]);
    // 对照组：断网时六个都是沙箱自己的。
    assert_shared_namespaces(NET_DENY, &[]);
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn host_net_grants_no_privilege_over_the_host_network() {
    require_e2e();
    // 不隔离网络以后真正撑着的一条。不拿「绑 1024 以下的端口」当判据：那个随系统设置变。
    // 没有沙箱外的对照：普通用户在沙箱外本来也建不出原始 socket，这条钉的是「进了沙箱没有
    // 多出权限」。
    let env = E2eEnv::new("e2e-net-priv");
    let out = python_with_net(&env, NET_HOST, &["-c", NO_NET_PRIVILEGE]);
    assert_success(&out, "--net host 下 capability 为空、建不出原始 socket");
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn host_net_can_list_interfaces_but_not_change_them() {
    require_e2e();
    // 「路由」netlink 放行以后，沙箱里看得到宿主的网卡，但仅此而已：和上一条是同一个意思，
    // 对宿主的网络没有特权。断网时连 netlink socket 都建不出来，那一头在 inner_net.rs 和规则表的
    // 单元用例里。
    let env = E2eEnv::new("e2e-net-ifaces");
    let args = ["-c", LIST_BUT_NOT_CHANGE_INTERFACES];
    let out = python_with_net(&env, NET_HOST, &args);
    assert_success(&out, "--net host 下能列网卡、不能改网卡");
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn host_abstract_socket_is_blocked_only_by_landlock_scopes() {
    require_e2e();
    let env = E2eEnv::new("e2e-net-abstract");
    // 名字带上进程号，避免和同机其他测试冲突。
    let name = format!("stabledge-sbx-e2e-net-{}", std::process::id());
    let addr = SocketAddr::from_abstract_name(name.as_bytes()).expect("构造抽象地址");
    let _listener = UnixListener::bind_addr(&addr).expect("宿主监听抽象 socket");
    // 对照组：宿主上能连上，证明监听确实建好了。
    UnixStream::connect_addr(&addr).expect("宿主侧应能连上抽象 socket");

    // 抽象 socket 按网络命名空间隔离。不隔离网络时沙箱和宿主在同一个网络命名空间里，只剩
    // Landlock 的作用域在挡：内核有（第 6 代起）就是 EPERM；没有就连得上——这是 --net host
    // 已知的缺口，这里照实钉住，哪天变了（比如启动器另加了一道）这条会红，提醒改说明。
    let abi = probe_value(&e2e_bin(), "landlock_abi");
    let abi: u32 = abi.parse().expect("landlock_abi 应是数字");
    let want = if abi >= LANDLOCK_ABI_WITH_SCOPES {
        "EPERM"
    } else {
        eprintln!("已知缺口：Landlock 第 {abi} 代没有作用域，挡不住抽象 socket");
        "OK"
    };
    let args = ["-c", UNIX_CONNECT, name.as_str(), want, "abstract"];
    let out = python_with_net(&env, NET_HOST, &args);
    let what = format!("Landlock 第 {abi} 代下连宿主的抽象 socket 应得到 {want}");
    assert_success(&out, &what);
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn host_net_does_not_expose_pathname_sockets_outside_binds() {
    require_e2e();
    let env = E2eEnv::new("e2e-net-pathsock");
    // 放在临时目录下另一个子目录里：只有 work 被绑进沙箱，这个目录在沙箱里不存在。
    // 路径名 socket 走文件系统，网络策略管不到它，不隔离网络时照旧看不见。
    let path = env.tmp().subdir("sock").join("host.sock");
    let _listener = UnixListener::bind(&path).expect("宿主监听路径名 socket");
    UnixStream::connect(&path).expect("宿主侧应能连上路径名 socket");

    let args = ["-c", UNIX_CONNECT, utf8(&path), "ENOENT", "path"];
    let out = python_with_net(&env, NET_HOST, &args);
    assert_success(&out, "沙箱里连未绑定目录下的 socket 应得到 ENOENT");
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn local_names_resolve_inside_the_sandbox() {
    require_e2e();
    // 过滤器只放行「路由」这一种 netlink；沙箱里的环境是空的；/etc 整个只读绑进来
    // （/etc/resolv.conf 若是指向 /run 的符号链接，在沙箱里是断的）。这几样加在一起，localhost
    // 仍应解析得出来。
    let env = E2eEnv::new("e2e-net-resolve");
    let out = python_with_net(&env, NET_HOST, &["-c", RESOLVE_LOCALHOST]);
    assert_success(&out, "--net host 下解析 localhost");
}
