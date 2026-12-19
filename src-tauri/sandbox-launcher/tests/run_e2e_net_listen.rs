//! `run` 子命令的端到端测试（网络）：`--net host`（不隔离网络）真的经过 bwrap 以后也不给监听。
//! 运行前提和方式与 run_e2e.rs 相同（被测二进制从 STABLEDGE_SBX_E2E_BIN 读，全部用例默认忽略）：
//!
//! ```text
//! STABLEDGE_SBX_E2E_BIN=<路径> cargo test --test run_e2e_net_listen -- --ignored
//! ```
//!
//! 只用本机回环和抽象 Unix socket，不连外网。为什么不给监听见 seccomp_rules_listen.rs 的
//! `HOST_NET_EPERM`；不经 bwrap 的同一组在 inner_net_listen.rs。

#![cfg(all(target_os = "linux", target_arch = "x86_64"))]

mod support;

use std::process::Output;

use support::e2e::*;
use support::net_listen::*;
use support::*;

fn require_e2e() {
    let _ = e2e_bin();
    require(BWRAP);
    require(PYTHON);
}

fn python_with_net(env: &E2eEnv, net: &str, args: &[&str]) -> Output {
    env.command_net(net, NO_EXTRA, PYTHON, args)
        .output()
        .expect("启动被测 stabledge-sandbox 失败")
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn host_net_cannot_listen_but_denied_net_still_can() {
    require_e2e();
    let env = E2eEnv::new("e2e-net-listen");

    // 对照组先跑：断网时沙箱有自己的网络命名空间，Unix socket 的监听照常能起。
    let name = abstract_name("e2e-deny");
    let out = python_with_net(&env, NET_DENY, &["-c", UNIX_LISTEN, name.as_str()]);
    assert_success(&out, "--net deny 下 Unix socket 的 bind 和 listen");

    // 不隔离网络：TCP 不 bind 直接 listen、Unix socket 的 listen 都是 EPERM。
    let name = abstract_name("e2e-host");
    let out = python_with_net(&env, NET_HOST, &["-c", LISTEN_MUST_BE_EPERM, name.as_str()]);
    assert_success(&out, "--net host 下 listen 应得到 EPERM");
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn host_net_cannot_bind_tcp_where_landlock_covers_it() {
    require_e2e();
    let env = E2eEnv::new("e2e-net-bind");
    let abi = probe_value(&e2e_bin(), "landlock_abi");
    let want = tcp_bind_outcome(&abi);
    let out = python_with_net(&env, NET_HOST, &["-c", TCP_BIND, want]);
    let what = format!("Landlock 第 {abi} 代下 TCP bind 应得到 {want}，UDP bind 应成功");
    assert_success(&out, &what);
}
