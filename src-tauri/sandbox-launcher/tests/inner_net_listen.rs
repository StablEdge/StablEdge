//! `inner` 子命令的集成测试：`--net host`（不隔离网络）下不给监听。连出去的用例在 inner_net.rs。
//!
//! 为什么不给：沙箱和宿主共用网络命名空间，目标程序一旦能监听，就能把宿主上别的程序刚放掉的
//! 回环端口接过去（见 seccomp_rules_listen.rs 的 `HOST_NET_EPERM`）。两道：seccomp 把 listen 整个拒掉，
//! Unix socket 的也在内；内核有 Landlock 第 4 代时 TCP 另外不能 bind。
//!
//! 直接跑 `inner`，不经过 bwrap。只用本机回环和抽象 Unix socket，不连外网，不在磁盘上留东西。

#![cfg(all(target_os = "linux", target_arch = "x86_64"))]

mod support;

use std::path::Path;
use std::process::{Command, Output};

use support::e2e::probe_value;
use support::net_listen::*;
use support::*;

/// 不 bind 直接 listen，再连自己一下：成功说明这样确实拿得到一个能收连接的端口。
const UNBOUND_LISTEN_WORKS: &str = "\
import socket
l = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
l.listen(1)
c = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
c.settimeout(5)
c.connect(('127.0.0.1', l.getsockname()[1]))
";

fn run_host_net(args: &[&str]) -> Output {
    sandbox_cmd_net(NET_HOST, NO_EXTRA, PYTHON, args)
        .output()
        .expect("启动 stabledge-sandbox 失败")
}

#[test]
fn host_net_cannot_listen_on_tcp_or_unix_sockets() {
    require(PYTHON);
    let name = abstract_name("inner-host");
    let out = run_host_net(&["-c", LISTEN_MUST_BE_EPERM, name.as_str()]);
    assert_success(&out, "--net host 下 listen 应得到 EPERM");
}

#[test]
fn unbound_listen_works_outside_the_sandbox() {
    // 对照组：不进沙箱时，不 bind 直接 listen 是成的，连得上。这样上一条里它被拒才说明是过滤器
    // 在起作用，也说明只靠「不让 bind」堵不住监听。
    require(PYTHON);
    let out = Command::new(PYTHON)
        .args(["-c", UNBOUND_LISTEN_WORKS])
        .output()
        .expect("启动 python3 失败");
    assert_success(&out, "沙箱外不 bind 直接 listen");
}

#[test]
fn host_net_cannot_bind_tcp_where_landlock_covers_it() {
    require(PYTHON);
    let abi = probe_value(Path::new(BIN), "landlock_abi");
    let want = tcp_bind_outcome(&abi);
    let out = run_host_net(&["-c", TCP_BIND, want]);
    let what = format!("Landlock 第 {abi} 代下 TCP bind 应得到 {want}，UDP bind 应成功");
    assert_success(&out, &what);
}

#[test]
fn unix_listen_still_works_when_net_is_denied() {
    // 对照组：断网的调用不拦 listen，脚本照旧能用 Unix socket 起本机的进程间服务。
    require(PYTHON);
    let name = abstract_name("inner-deny");
    let out = run_sandboxed(NO_EXTRA, PYTHON, &["-c", UNIX_LISTEN, name.as_str()]);
    assert_success(&out, "--net deny 下 Unix socket 的 bind 和 listen");
}
