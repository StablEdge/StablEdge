//! `run` 子命令的端到端测试：真的经过 bwrap 建沙箱，再由内层施加 Landlock / seccomp。
//!
//! Ubuntu 23.10 起默认限制非特权进程创建 user namespace，只有被 AppArmor 单独放行的
//! 启动器才能建沙箱。cargo 编出的 target/... 路径没有被放行，所以被测二进制从环境
//! 变量 STABLEDGE_SBX_E2E_BIN 读，不用 CARGO_BIN_EXE_*。
//!
//! 运行方式：
//!
//! ```text
//! STABLEDGE_SBX_E2E_BIN=<路径> cargo test --test run_e2e -- --ignored
//! ```
//!
//! 每个测试都标了 `#[ignore]`，平时的 `cargo test` 不跑。依赖 /usr/bin/bwrap、
//! python3、sleep、unshare、true，缺了就明确失败。测试临时目录（TMPDIR）和被测
//! 二进制都不能放在家目录下，见 `home_directory_is_absent`。

#![cfg(all(target_os = "linux", target_arch = "x86_64"))]

mod support;

use std::fs;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::Duration;

use support::e2e::*;
use support::*;

/// 每个测试的公共前置检查。
fn require_e2e() {
    let _ = e2e_bin();
    require(BWRAP);
    require(PYTHON);
}

fn utf8(path: &std::path::Path) -> &str {
    path.to_str().expect("测试路径应是 UTF-8")
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn home_directory_is_absent() {
    require_e2e();
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .expect("需要设置 HOME");
    assert!(
        home.is_absolute() && home.parent().is_some(),
        "HOME 不合理：{}",
        home.display()
    );
    assert!(home.is_dir(), "宿主上的家目录应存在：{}", home.display());
    let env = E2eEnv::new("e2e-home");
    // 前提：被测二进制和测试临时目录都不在家目录下。否则 bwrap 为了挂载它们，
    // 会在沙箱里建出家目录这一级空目录，本测试就失去意义。
    assert!(
        !env.work().starts_with(&home),
        "测试临时目录在家目录下（{}），请把 TMPDIR 设到家目录之外",
        env.work().display()
    );
    let bin = fs::canonicalize(e2e_bin()).expect("解析被测二进制路径");
    assert!(
        !bin.starts_with(&home),
        "被测二进制在家目录下：{}",
        bin.display()
    );

    let code = "import os, sys\nsys.exit(3 if os.path.exists(sys.argv[1]) else 0)\n";
    let out = env.run(NO_EXTRA, PYTHON, &["-c", code, utf8(&home)]);
    assert_success(&out, "沙箱里不应存在家目录");
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn ro_is_read_only_and_rw_is_visible_on_host() {
    require_e2e();
    let env = E2eEnv::new("e2e-rw");
    let ro = env.tmp().subdir("ro");
    fs::write(ro.join("data.txt"), "sbx-ro").expect("写文件");
    // 截断单独试：Landlock 第 1、2 代（Ubuntu 22.04、Debian 12 的内核）管不住 truncate(2)，
    // 那里只有外层 bwrap 的只读绑定挡着，这一项是它的唯一检查。
    let code = "\
import os, sys
ro, work = sys.argv[1], sys.argv[2]
with open(ro + '/data.txt') as f:
    if f.read() != 'sbx-ro':
        sys.exit(3)
for path, mode in ((ro + '/new.txt', 'w'), (ro + '/data.txt', 'a')):
    try:
        open(path, mode).close()
        sys.exit(4)
    except OSError:
        pass
try:
    os.truncate(ro + '/data.txt', 0)
    sys.exit(5)
except OSError:
    pass
with open(work + '/out.txt', 'w') as f:
    f.write('sbx-rw')
";
    let out = env.run(
        ["--ro", utf8(&ro)],
        PYTHON,
        &["-c", code, utf8(&ro), utf8(env.work())],
    );
    assert_success(&out, "--ro 可读不可写、--rw 可写");
    assert_eq!(
        fs::read_to_string(env.work().join("out.txt")).expect("宿主上应看到写出的文件"),
        "sbx-rw"
    );
    assert!(!ro.join("new.txt").exists(), "--ro 目录里不应出现新文件");
    assert_eq!(
        fs::read_to_string(ro.join("data.txt")).expect("读文件"),
        "sbx-ro"
    );
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn cannot_create_files_under_root() {
    require_e2e();
    let env = E2eEnv::new("e2e-root");
    let code = "\
import os, sys
try:
    open('/stabledge-sbx-probe', 'w').close()
    sys.exit(3)
except OSError:
    pass
try:
    os.mkdir('/stabledge-sbx-probe-dir')
    sys.exit(4)
except OSError:
    pass
";
    let out = env.run(NO_EXTRA, PYTHON, &["-c", code]);
    assert_success(&out, "根目录下建文件、建目录都应失败");
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn inet_socket_fails() {
    require_e2e();
    let env = E2eEnv::new("e2e-net");
    let code = "\
import socket, sys
try:
    socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sys.exit(3)
except OSError:
    pass
";
    let out = env.run(NO_EXTRA, PYTHON, &["-c", code]);
    assert_success(&out, "AF_INET socket 应建不出来");
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn pid_namespace_hides_host_processes() {
    require_e2e();
    require(SLEEP);
    let env = E2eEnv::new("e2e-pid");
    let host_sleep = KillOnDrop(Command::new(SLEEP).arg("300").spawn().expect("启动 sleep"));
    let pid = host_sleep.0.id().to_string();
    let pid_num: i32 = pid.parse().expect("pid");
    assert!(process_alive(pid_num), "对照：宿主上的 sleep 应在运行");

    let code = "\
import os, sys
pid = int(sys.argv[1])
procs = [d for d in os.listdir('/proc') if d.isdigit()]
if len(procs) >= 10:
    print('visible processes:', procs)
    sys.exit(3)
try:
    os.kill(pid, 0)
except ProcessLookupError:
    sys.exit(0)
except PermissionError:
    sys.exit(5)
sys.exit(4)
";
    let out = env.run(NO_EXTRA, PYTHON, &["-c", code, pid.as_str()]);
    assert_success(&out, "沙箱里 /proc 进程很少，且看不到宿主的 sleep");
    drop(host_sleep);
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn nested_user_namespace_fails() {
    require_e2e();
    require(UNSHARE);
    require(TRUE);
    let env = E2eEnv::new("e2e-userns");
    let out = env.run(NO_EXTRA, UNSHARE, &["-U", TRUE]);
    assert!(
        !out.status.success(),
        "沙箱里 unshare -U 应失败，stderr: {}",
        stderr_text(&out)
    );
    // 排除「unshare 本身没执行起来」：那是启动器 / 内层的错误码。
    assert!(
        !matches!(out.status.code(), Some(125..=127)),
        "unshare 应运行起来后失败，实际 {:?}，stderr: {}",
        out.status,
        stderr_text(&out)
    );
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn exit_codes_pass_through() {
    require_e2e();
    let env = E2eEnv::new("e2e-exit");
    let out = env.run(NO_EXTRA, PYTHON, &["-c", "raise SystemExit(7)"]);
    assert_eq!(out.status.code(), Some(7), "stderr: {}", stderr_text(&out));

    let out = env.run(NO_EXTRA, "/usr/bin/stabledge-sbx-no-such-program", &[]);
    assert_failure(&out, 127, "SBX_EXEC_NOT_FOUND");
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn cwd_takes_effect() {
    require_e2e();
    let env = E2eEnv::new("e2e-cwd");
    let out = env.run(NO_EXTRA, PYTHON, &["-c", "import os\nprint(os.getcwd())\n"]);
    assert_success(&out, "打印工作目录");
    assert_eq!(stdout_text(&out).trim(), utf8(env.work()));
}

/// 辅助进程：启动沙箱，打印它的 pid 后挂起，等测试来杀。
const PARENT_HELPER: &str = "\
import signal, subprocess, sys
p = subprocess.Popen(sys.argv[1:], stdout=subprocess.DEVNULL)
print(p.pid, flush=True)
while True:
    signal.pause()
";

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn sandbox_dies_with_host_parent() {
    require_e2e();
    require(SLEEP);
    let env = E2eEnv::new("e2e-parent");
    let sandbox = env.command(NO_EXTRA, SLEEP, &["300"]);
    let mut helper_cmd = Command::new(PYTHON);
    helper_cmd
        .args(["-c", PARENT_HELPER])
        .arg(sandbox.get_program())
        .args(sandbox.get_args())
        .stdout(Stdio::piped());
    let mut helper = KillOnDrop(helper_cmd.spawn().expect("启动辅助进程"));

    let stdout = helper.0.stdout.take().expect("辅助进程的 stdout");
    let mut line = String::new();
    BufReader::new(stdout)
        .read_line(&mut line)
        .expect("读辅助进程输出");
    let pid: i32 = line
        .trim()
        .parse()
        .unwrap_or_else(|_| panic!("辅助进程应打印沙箱 pid，实际：{line:?}"));

    // 先等沙箱里的 sleep 真正跑起来，记下整棵进程树。
    let mut tree = Vec::new();
    let started = wait_until(Duration::from_secs(10), || {
        tree = descendants(pid);
        tree.iter().any(|p| argv0(*p).as_deref() == Some(SLEEP))
    });
    tree.push(pid);
    if !started {
        kill_all(&tree);
        panic!("10 秒内没看到沙箱里的 sleep，进程树：{tree:?}");
    }

    helper.0.kill().expect("杀辅助进程");
    helper.0.wait().expect("回收辅助进程");

    let gone = wait_until(Duration::from_secs(5), || {
        tree.iter().all(|p| !process_alive(*p))
    });
    if !gone {
        let left: Vec<i32> = tree.iter().copied().filter(|p| process_alive(*p)).collect();
        kill_all(&tree);
        panic!("宿主侧父进程被杀 5 秒后沙箱仍有进程存活：{left:?}");
    }
}
