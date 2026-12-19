//! `run` 子命令的端到端测试（二）：环境变量、身份和 capability、Unix socket 隔离、
//! 进程数上限。运行前提和方式与 run_e2e.rs 相同（被测二进制从 STABLEDGE_SBX_E2E_BIN
//! 读，全部用例默认忽略）：
//!
//! ```text
//! STABLEDGE_SBX_E2E_BIN=<路径> cargo test --test run_e2e_isolation -- --ignored
//! ```
//!
//! 「沙箱里给宿主进程发信号得到 ESRCH」已由 run_e2e.rs 的
//! `pid_namespace_hides_host_processes` 覆盖，这里不重复。

#![cfg(all(target_os = "linux", target_arch = "x86_64"))]

mod support;

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::os::linux::net::SocketAddrExt;
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::net::{SocketAddr, UnixListener, UnixStream};
use std::path::Path;

use support::e2e::*;
use support::*;

/// 打印环境变量用 coreutils 的 env，不用 python：环境为空时 python 会按 PEP 538
/// 自己往 os.environ 里加 LC_CTYPE，精确比较键集合就不成立了。
const ENV: &str = "/usr/bin/env";
/// `env -0`：每项以 NUL 结尾，值里有换行或非 UTF-8 字节也能原样切开。
const ENV_NUL_FLAG: &str = "-0";
const NUL: u8 = 0;
const ASSIGN: u8 = b'=';

/// 宿主设置、但不点名的变量：沙箱里不应出现。
const LEAK_VAR: &str = "SBX_E2E_LEAK";
/// 点名透传的变量和它的值。
const PASS_VAR: &str = "SBX_E2E_PASS";
const PASS_VALUE: &str = "sbx-pass-value";
/// 点名透传、值不是合法 UTF-8 的变量：确认整条链路按字节传，不做转码。
const RAW_VAR: &str = "SBX_E2E_RAW";
const RAW_VALUE: &[u8] = b"sbx-\xff\xfe-raw";
/// bwrap 切到 `--chdir` 的目录后自己设的变量，值就是那个目录（即 `--cwd`）。它不是从宿主
/// 环境里带进来的，是沙箱环境里唯一一个调用方没点名也会出现的变量（bubblewrap 0.9.0 实测）。
const BWRAP_PWD_VAR: &str = "PWD";

const ROOT_UID: libc::uid_t = 0;
/// /proc/<pid>/status 里 capability 字段是十六进制。
const MASK_RADIX: u32 = 16;

/// `--rlimit-nproc` 的值，以及 fork 次数的硬上限：上限没生效时也不至于把宿主拖垮。
const NPROC_LIMIT: u64 = 20;
const FORK_ATTEMPT_CAP: u64 = 64;

fn require_e2e() {
    let _ = e2e_bin();
    require(BWRAP);
}

fn utf8(path: &Path) -> &str {
    path.to_str().expect("测试路径应是 UTF-8")
}

/// 把 `env -0` 的输出解析成 键 → 值（都按字节）。
fn parse_env(raw: &[u8]) -> BTreeMap<Vec<u8>, Vec<u8>> {
    raw.split(|b| *b == NUL)
        .filter(|entry| !entry.is_empty())
        .map(|entry| {
            let at = entry
                .iter()
                .position(|b| *b == ASSIGN)
                .unwrap_or_else(|| panic!("env 输出里有不含 = 的项：{entry:?}"));
            (entry[..at].to_vec(), entry[at + 1..].to_vec())
        })
        .collect()
}

/// 取 status 里 `名字:\t值` 一行的值。
fn status_field<'a>(status: &'a str, name: &str) -> &'a str {
    status
        .lines()
        .find_map(|line| line.strip_prefix(name)?.strip_prefix(':'))
        .map(str::trim)
        .unwrap_or_else(|| panic!("status 里没有 {name} 字段：\n{status}"))
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn only_named_variables_reach_the_sandbox() {
    require_e2e();
    require(ENV);
    let env = E2eEnv::new("e2e-env");
    let mut cmd = env.command(
        ["--env-pass", PASS_VAR, "--env-pass", RAW_VAR],
        ENV,
        &[ENV_NUL_FLAG],
    );
    cmd.env(LEAK_VAR, "sbx-leak")
        .env(PASS_VAR, PASS_VALUE)
        .env(RAW_VAR, OsString::from_vec(RAW_VALUE.to_vec()));
    let out = cmd.output().expect("启动被测 stabledge-sandbox 失败");
    assert_success(&out, "沙箱里运行 env -0");

    let seen = parse_env(&out.stdout);
    // 测试进程继承了 cargo 的整套环境（PATH、HOME 等，其中也有它自己的 PWD），键集合精确相等
    // 才说明它们都没漏进去；PWD 的值必须是沙箱的工作目录，而不是测试进程的那个。
    let expected: BTreeMap<Vec<u8>, Vec<u8>> = [
        (PASS_VAR.as_bytes().to_vec(), PASS_VALUE.as_bytes().to_vec()),
        (RAW_VAR.as_bytes().to_vec(), RAW_VALUE.to_vec()),
        (
            BWRAP_PWD_VAR.as_bytes().to_vec(),
            env.work().as_os_str().as_bytes().to_vec(),
        ),
    ]
    .into_iter()
    .collect();
    assert_eq!(
        seen, expected,
        "沙箱里的环境应只有点名的变量和 bwrap 设的 PWD，值按字节不变"
    );
    assert!(
        !seen.contains_key(LEAK_VAR.as_bytes()),
        "未点名的 {LEAK_VAR} 不应出现"
    );
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn installed_binary_rejects_loader_variables() {
    // run_args.rs 用 cargo 编出的二进制测过同样的拒绝；这里确认实际放行的那份也一样。
    require_e2e();
    require(TRUE);
    // 不在宿主上真的设置 LD_PRELOAD：动态加载器会先把它用在启动器自己身上，stderr
    // 里多出加载器的报错。名字校验在取值之前，变量没设置也会按名字被拒。
    let env = E2eEnv::new("e2e-ldpreload");
    let out = env.run(["--env-pass", "LD_PRELOAD"], TRUE, &[]);
    assert_failure(&out, 125, "SBX_ARGS_INVALID");
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn uid_matches_host_and_capabilities_are_empty() {
    require_e2e();
    require(CAT);
    // SAFETY: getuid 没有参数，总是成功，不涉及内存。
    let host_uid = unsafe { libc::getuid() };
    assert_ne!(
        host_uid, ROOT_UID,
        "请用普通用户运行：root 下 uid 相等说明不了映射是否正确"
    );
    let env = E2eEnv::new("e2e-ids");
    let out = env.run(NO_EXTRA, CAT, &["/proc/self/status"]);
    assert_success(&out, "沙箱里读 /proc/self/status");
    let status = stdout_text(&out);

    // Uid 行是 实际 / 有效 / 保存 / 文件系统 四个 uid，都应等于宿主 uid。
    let host = host_uid.to_string();
    let uids: Vec<&str> = status_field(&status, "Uid").split_whitespace().collect();
    assert!(
        !uids.is_empty() && uids.iter().all(|u| *u == host),
        "沙箱里的 uid 应全部等于宿主 uid {host}，实际 {uids:?}"
    );
    for name in ["CapEff", "CapBnd"] {
        let raw = status_field(&status, name);
        let mask = u64::from_str_radix(raw, MASK_RADIX)
            .unwrap_or_else(|_| panic!("{name} 不是十六进制：{raw}"));
        assert_eq!(mask, 0, "{name} 应为空，实际 {raw}");
    }
}

/// 沙箱里连接 Unix socket，期望失败；`errno` 名字由调用方给，失败时打印实际错误。
const UNIX_CONNECT: &str = r#"
import errno, socket, sys
addr, want = sys.argv[1], sys.argv[2]
if sys.argv[3] == 'abstract':
    addr = '\0' + addr
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
try:
    s.connect(addr)
    sys.exit('connect should fail')
except OSError as e:
    if errno.errorcode.get(e.errno) != want:
        sys.exit('want %s, got %r' % (want, e))
"#;

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn host_abstract_socket_is_unreachable() {
    require_e2e();
    require(PYTHON);
    let env = E2eEnv::new("e2e-abstract");
    // 名字带上进程号，避免和同机其他测试冲突。
    let name = format!("stabledge-sbx-e2e-{}", std::process::id());
    let addr = SocketAddr::from_abstract_name(name.as_bytes()).expect("构造抽象地址");
    let _listener = UnixListener::bind_addr(&addr).expect("宿主监听抽象 socket");
    // 对照组：宿主上能连上，证明监听确实建好了。
    UnixStream::connect_addr(&addr).expect("宿主侧应能连上抽象 socket");

    // 抽象 socket 按网络命名空间隔离：--net deny 时沙箱在新的网络命名空间里，
    // 这个名字不存在，内核返回 ECONNREFUSED。
    let out = env.run(
        NO_EXTRA,
        PYTHON,
        &[
            "-c",
            UNIX_CONNECT,
            name.as_str(),
            "ECONNREFUSED",
            "abstract",
        ],
    );
    assert_success(&out, "沙箱里连宿主的抽象 socket 应失败");
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn pathname_socket_outside_binds_is_unreachable() {
    require_e2e();
    require(PYTHON);
    let env = E2eEnv::new("e2e-pathsock");
    // 放在临时目录下另一个子目录里：只有 work 被绑进沙箱，这个目录在沙箱里不存在。
    let path = env.tmp().subdir("sock").join("host.sock");
    let _listener = UnixListener::bind(&path).expect("宿主监听路径名 socket");
    UnixStream::connect(&path).expect("宿主侧应能连上路径名 socket");

    let out = env.run(
        NO_EXTRA,
        PYTHON,
        &["-c", UNIX_CONNECT, utf8(&path), "ENOENT", "path"],
    );
    assert_success(&out, "沙箱里连未绑定目录下的 socket 应得到 ENOENT");
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn nproc_limit_stops_fork_inside_sandbox() {
    require_e2e();
    require(PYTHON);
    // 子进程挂起等信号，父进程一直 fork 到失败，最后统一杀掉回收。
    let code = "\
import os, signal, sys
cap = int(sys.argv[1])
pids, failed = [], None
while len(pids) < cap:
    try:
        pid = os.fork()
    except BlockingIOError as e:
        failed = e
        break
    if not pid:
        signal.pause()
        os._exit(os.EX_OK)
    pids.append(pid)
for pid in pids:
    os.kill(pid, signal.SIGKILL)
for pid in pids:
    os.wait()
if not pids:
    sys.exit('no child could be forked')
if failed is None:
    sys.exit('fork never failed after %d children' % len(pids))
print(len(pids))
";
    let env = E2eEnv::new("e2e-nproc");
    let limit = NPROC_LIMIT.to_string();
    let cap = FORK_ATTEMPT_CAP.to_string();
    let out = env.run(
        ["--rlimit-nproc", limit.as_str()],
        PYTHON,
        &["-c", code, cap.as_str()],
    );
    assert_success(&out, "进程数上限下 fork 应先成功若干次再得到 EAGAIN");
    let forked: u64 = stdout_text(&out).trim().parse().expect("应打印子进程数");
    assert!(
        forked < NPROC_LIMIT,
        "子进程数 {forked} 应小于上限 {NPROC_LIMIT}"
    );
}
