//! 配真启动器的端到端用例：带联网的调用（策略是 `NetworkPolicy::HttpsProxyAllowlist`）宿主按不隔离网络
//! 交给真启动器，见 `linux_args.rs` 文件头「网络」。全部 `#[ignore]`，前提和 `linux_e2e_tests.rs` 一样，
//! 另要系统的 `/usr/bin/python3`。不需要外网：对端是测试自己（沙箱外面）在本机回环上起的监听。
//!
//! 运行：`STABLEDGE_SBX_E2E_BIN=<路径> cargo test --lib security::sandbox::linux::e2e_tests::net -- --ignored`

use std::ffi::OsString;
use std::io::Write;
use std::net::{Ipv4Addr, TcpListener};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;

use super::real_launcher;
use crate::security::exec::OneshotOutput;
use crate::security::sandbox::linux::execute_with;
use crate::security::sandbox::linux_probe::ProbeGate;
use crate::security::sandbox::linux_test_support::CallFixture;
use crate::security::sandbox::network_proxy::NetworkProxy;
use crate::security::sandbox::{LeaseUnavailable, NetworkPolicy, SandboxCommand};

const PYTHON: &str = "/usr/bin/python3";
const GREETING: &str = "hello-from-the-host";
const ACCEPT_POLL: Duration = Duration::from_millis(20);
/// 和 `skill_script/runtime.rs` 注入的变量同名；脚本从它读代理的地址和令牌。
const ENV_HTTPS_PROXY: &str = "HTTPS_PROXY";

/// 直接开套接字连本机回环上的端口（端口号是第一个参数），把收到的第一行打印出来。
const CONNECT_DIRECT: &str = r#"
import socket, sys
peer = socket.create_connection(("127.0.0.1", int(sys.argv[1])), 5)
print(peer.makefile().readline().strip())
"#;

/// 同一个端口，改经环境变量里的代理去连：打印代理回的状态行，再打印隧道那头的第一行。
const CONNECT_THROUGH_PROXY: &str = r#"
import base64, os, socket, sys
from urllib.parse import urlsplit
proxy = urlsplit(os.environ["HTTPS_PROXY"])
auth = base64.b64encode(f"{proxy.username}:{proxy.password}".encode()).decode()
target = f"127.0.0.1:{sys.argv[1]}"
tunnel = socket.create_connection((proxy.hostname, proxy.port), 5)
request = f"CONNECT {target} HTTP/1.1\r\nHost: {target}\r\nProxy-Authorization: Basic {auth}\r\n\r\n"
tunnel.sendall(request.encode())
lines = tunnel.makefile()
print(lines.readline().strip())
lines.readline()
print(lines.readline().strip())
"#;

/// 连得上打印 connected，连不上打印 unreachable。
const TRY_CONNECT: &str = r#"
import socket, sys
try:
    socket.create_connection(("127.0.0.1", int(sys.argv[1])), 5)
    print("connected")
except OSError:
    print("unreachable")
"#;

/// TCP 和 Unix 套接字各监听一次，打印结果。没有过滤器时前一个成功、后一个是 EINVAL（没绑地址）。
const TRY_LISTEN: &str = r#"
import errno, socket
for family in (socket.AF_INET, socket.AF_UNIX):
    try:
        socket.socket(family, socket.SOCK_STREAM).listen(1)
        print("listening")
    except OSError as error:
        print(errno.errorcode.get(error.errno, error.errno))
"#;

/// 测试进程在本机回环上起的监听：来一个连接回一句话，记下来过几个。
struct HostListener {
    port: u16,
    stop: Arc<AtomicBool>,
    accepting: JoinHandle<usize>,
}

impl HostListener {
    fn start() -> Self {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("bind");
        let port = listener.local_addr().expect("local address").port();
        listener.set_nonblocking(true).expect("nonblocking");
        let stop = Arc::new(AtomicBool::new(false));
        let stopping = Arc::clone(&stop);
        let accepting = std::thread::spawn(move || {
            let mut accepted = 0;
            while !stopping.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        accepted += 1;
                        let _ = writeln!(stream, "{GREETING}");
                    }
                    Err(_) => std::thread::sleep(ACCEPT_POLL),
                }
            }
            accepted
        });
        Self {
            port,
            stop,
            accepting,
        }
    }

    /// 停下来，返回来过几个连接。
    fn finish(self) -> usize {
        self.stop.store(true, Ordering::SeqCst);
        self.accepting.join().expect("accept thread")
    }
}

fn python(call: &CallFixture, code: &str, arguments: &[String]) -> SandboxCommand {
    let mut args: Vec<OsString> = vec!["-I".into(), "-c".into(), code.into()];
    args.extend(arguments.iter().map(OsString::from));
    SandboxCommand {
        program: PathBuf::from(PYTHON),
        args,
        cwd: call.policy.writable_roots[0].clone(),
        env: Vec::new(),
    }
}

/// 把这次调用换成带联网的：起一个本次专用的代理，策略带上它，代理地址照宿主的做法放进脚本的环境。
/// 返回的代理要拿到脚本结束。
async fn go_online(call: &mut CallFixture, command: &mut SandboxCommand) -> NetworkProxy {
    let proxy = NetworkProxy::start().await.expect("proxy");
    call.policy.network = NetworkPolicy::HttpsProxyAllowlist {
        proxy_port: proxy.port(),
        proxy_token: proxy.token().to_owned(),
        on_lease_unavailable: LeaseUnavailable::RunOffline,
    };
    command
        .env
        .push((ENV_HTTPS_PROXY.into(), proxy.proxy_url().into()));
    proxy
}

async fn run(call: &CallFixture, command: SandboxCommand) -> OneshotOutput {
    execute_with(&real_launcher(), &ProbeGate::new(), command, &call.policy)
        .await
        .expect("run")
}

#[tokio::test]
#[ignore = "需要已被 AppArmor 放行的启动器，见文件头"]
async fn online_script_connects_straight_to_a_port_on_the_host_loopback() {
    let host = HostListener::start();
    let mut call = CallFixture::new();
    let mut command = python(&call, CONNECT_DIRECT, &[host.port.to_string()]);
    let _proxy = go_online(&mut call, &mut command).await;

    let output = run(&call, command).await;
    assert_eq!(output.exit_code, 0, "stderr: {}", output.stderr);
    assert_eq!(output.stdout, format!("{GREETING}\n"));
    assert_eq!(host.finish(), 1);
}

#[tokio::test]
#[ignore = "需要已被 AppArmor 放行的启动器，见文件头"]
async fn online_script_reaches_the_same_port_through_its_proxy() {
    let host = HostListener::start();
    let mut call = CallFixture::new();
    let mut command = python(&call, CONNECT_THROUGH_PROXY, &[host.port.to_string()]);
    let _proxy = go_online(&mut call, &mut command).await;

    let output = run(&call, command).await;
    assert_eq!(output.exit_code, 0, "stderr: {}", output.stderr);
    assert_eq!(
        output.stdout,
        format!("HTTP/1.1 200 Connection Established\n{GREETING}\n")
    );
    assert_eq!(host.finish(), 1);
}

#[tokio::test]
#[ignore = "需要已被 AppArmor 放行的启动器，见文件头"]
async fn online_script_cannot_listen() {
    let mut call = CallFixture::new();
    let mut command = python(&call, TRY_LISTEN, &[]);
    let _proxy = go_online(&mut call, &mut command).await;

    let output = run(&call, command).await;
    assert_eq!(output.exit_code, 0, "stderr: {}", output.stderr);
    assert_eq!(output.stdout, "EPERM\nEPERM\n");
}

/// 对照：不带联网的调用（`NetworkPolicy::Deny`）连不上同一个监听。
#[tokio::test]
#[ignore = "需要已被 AppArmor 放行的启动器，见文件头"]
async fn offline_script_cannot_reach_the_host_loopback() {
    let host = HostListener::start();
    let call = CallFixture::new();
    let command = python(&call, TRY_CONNECT, &[host.port.to_string()]);

    let output = run(&call, command).await;
    assert_eq!(output.exit_code, 0, "stderr: {}", output.stderr);
    assert_eq!(output.stdout, "unreachable\n");
    assert_eq!(host.finish(), 0);
}
