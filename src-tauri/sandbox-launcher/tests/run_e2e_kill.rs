//! `run` 子命令的端到端测试（四）：外层 bwrap 被直接杀掉时，沙箱里的进程一个不剩。
//! 运行前提和方式与 run_e2e.rs 相同（被测二进制从 STABLEDGE_SBX_E2E_BIN 读，用例默认忽略）：
//!
//! ```text
//! STABLEDGE_SBX_E2E_BIN=<路径> cargo test --test run_e2e_kill -- --ignored
//! ```
//!
//! 和 run_e2e.rs 的 `sandbox_dies_with_host_parent` 的区别：那一条杀的是启动器的父进程；
//! 这一条杀的是宿主登记的那个进程本身（启动器 execve 成的外层 bwrap），而且沙箱里有一个
//! 已经脱离原会话、被沙箱里的 1 号进程收养的后台进程。宿主清理进程时走的就是这条路。

#![cfg(all(target_os = "linux", target_arch = "x86_64"))]

mod support;

use std::fs;
use std::time::Duration;

use support::e2e::*;
use support::*;

/// 外层 bwrap 的 argv[0]（启动器拼命令行时写死的名字）。
const BWRAP_ARGV0: &str = "bwrap";

/// 沙箱里的主程序：经一个马上退出的中间进程起一个新会话里的 sleep（于是它成了孤儿，
/// 由沙箱里的 1 号进程收养），自己一直挂着。
const DETACH_AND_WAIT: &str = r#"
import signal, subprocess, sys
middle = "import subprocess, sys; subprocess.Popen([sys.argv[1], '300'], start_new_session=True)"
subprocess.run([sys.executable, '-c', middle, sys.argv[1]], check=True)
while True:
    signal.pause()
"#;

/// 从 /proc/<pid>/stat 取会话号（`)` 之后第 4 个字段）。
fn session_of(pid: i32) -> Option<i32> {
    let stat = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let rest = &stat[stat.rfind(')')? + 1..];
    rest.split_whitespace().nth(3)?.parse().ok()
}

fn named(tree: &[i32], name: &str) -> Vec<i32> {
    tree.iter()
        .copied()
        .filter(|pid| argv0(*pid).as_deref() == Some(name))
        .collect()
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn sandbox_dies_when_outer_bwrap_is_killed() {
    let _ = e2e_bin();
    require(BWRAP);
    require(PYTHON);
    require(SLEEP);
    let env = E2eEnv::new("e2e-kill-outer");
    let child = env
        .command(NO_EXTRA, PYTHON, &["-c", DETACH_AND_WAIT, SLEEP])
        .spawn()
        .expect("启动被测 stabledge-sandbox 失败");
    let mut sandbox = KillOnDrop(child);
    let root = i32::try_from(sandbox.0.id()).expect("pid 应放得进 i32");

    // 等到：后台的 sleep 已经起来，中间进程已经退出（只剩主程序一个 python）。
    let mut tree = Vec::new();
    let settled = wait_until(Duration::from_secs(10), || {
        tree = descendants(root);
        named(&tree, SLEEP).len() == 1 && named(&tree, PYTHON).len() == 1
    });
    if !settled {
        kill_all(&tree);
        panic!("10 秒内没等到「一个 python 加一个后台 sleep」，进程树：{tree:?}");
    }
    let main = named(&tree, PYTHON)[0];
    let background = named(&tree, SLEEP)[0];

    // 前提一：宿主登记的这个 pid 就是外层 bwrap（启动器已经 execve 成它）。
    assert_eq!(
        argv0(root).as_deref(),
        Some(BWRAP_ARGV0),
        "被测进程应已变成外层 bwrap"
    );
    // 前提二：后台进程确实脱离了主程序的会话。
    let sessions = (session_of(main), session_of(background));
    if sessions.0.is_none() || sessions.1.is_none() || sessions.0 == sessions.1 {
        kill_all(&tree);
        panic!("后台进程应在另一个会话里，实际（主程序, 后台）= {sessions:?}");
    }

    // 直接 SIGKILL 外层 bwrap：它来不及做任何清理，靠的只有 --die-with-parent 和 pid namespace。
    sandbox.0.kill().expect("杀外层 bwrap");
    sandbox.0.wait().expect("回收外层 bwrap");

    let gone = wait_until(Duration::from_secs(5), || {
        tree.iter().all(|pid| !process_alive(*pid))
    });
    if !gone {
        let left: Vec<i32> = tree
            .iter()
            .copied()
            .filter(|pid| process_alive(*pid))
            .collect();
        kill_all(&tree);
        panic!("外层 bwrap 被杀 5 秒后沙箱里仍有进程存活：{left:?}（后台进程 {background}）");
    }
}
