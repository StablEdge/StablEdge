//! `inner` 子命令的集成测试（二）：描述符、退出码、参数错误、CPU 上限。
//! 内存和进程数上限见 inner_state.rs。

#![cfg(all(target_os = "linux", target_arch = "x86_64"))]

mod support;

use std::fs::{self, File};
use std::io;
use std::os::fd::AsRawFd;
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::process::Command;

use support::*;

/// 测试里故意漏给子进程的描述符号。
const LEAKED_FD: i32 = 9;
/// `F_SETFD` 的「不带任何标志」：清掉 CLOEXEC。
const FD_FLAGS_NONE: i32 = 0;

/// 让子进程在 exec 前把 `raw` 放到 [`LEAKED_FD`] 上，且不带 CLOEXEC。
fn leak_fd_as_9(cmd: &mut Command, raw: i32) {
    // SAFETY: pre_exec 回调运行在 fork 之后的子进程里，只调用异步信号安全的 dup2 和 fcntl。
    unsafe {
        cmd.pre_exec(move || {
            // `raw` 恰好就是这个号时 dup2 什么也不做，CLOEXEC 还在，描述符到不了目标程序，
            // 对照组就会失败。并行跑测试时文件偶尔正好开在这个号上（Fedora 44 上撞到过）。
            let rc = if raw == LEAKED_FD {
                libc::fcntl(raw, libc::F_SETFD, FD_FLAGS_NONE)
            } else {
                libc::dup2(raw, LEAKED_FD)
            };
            if rc < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
}

#[test]
fn inherited_extra_fds_are_closed() {
    require(PYTHON);
    let tmp = TempDir::new("fd");
    let leaked = tmp.path().join("leaked.txt");
    fs::write(&leaked, "leak").expect("写文件");
    let file = File::open(&leaked).expect("打开文件");
    let code = format!(
        "import os, sys\nsys.exit(3 if os.path.exists('/proc/self/fd/{LEAKED_FD}') else 0)\n"
    );
    let code = code.as_str();

    // 对照组：不经过启动器时 9 号描述符确实传到了 python 里，证明测试本身有效。
    let mut direct = Command::new(PYTHON);
    direct.args(["-c", code]);
    leak_fd_as_9(&mut direct, file.as_raw_fd());
    let out = direct.output().expect("启动 python3");
    assert_eq!(out.status.code(), Some(3), "对照组应能看到 9 号描述符");

    let mut cmd = sandbox_cmd(NO_EXTRA, PYTHON, &["-c", code]);
    leak_fd_as_9(&mut cmd, file.as_raw_fd());
    let out = cmd.output().expect("启动 stabledge-sandbox");
    assert_success(&out, "沙箱里 9 号描述符应已关闭");
}

#[test]
fn target_exit_code_is_passed_through() {
    require(PYTHON);
    let out = run_sandboxed(NO_EXTRA, PYTHON, &["-c", "raise SystemExit(7)"]);
    assert_eq!(out.status.code(), Some(7), "stderr: {}", stderr_text(&out));
}

#[test]
fn missing_program_exits_127() {
    let out = run_sandboxed(NO_EXTRA, "/usr/bin/stabledge-sbx-no-such-program", &[]);
    assert_failure(&out, 127, "SBX_EXEC_NOT_FOUND");
}

#[test]
fn missing_net_is_args_error() {
    let out = run_raw(&["inner", "--ro", "/etc", "--", TRUE]);
    assert_failure(&out, 125, "SBX_ARGS_INVALID");
}

#[test]
fn relative_path_is_args_error() {
    let out = run_raw(&["inner", "--ro", "etc", "--net", "deny", "--", TRUE]);
    assert_failure(&out, 125, "SBX_ARGS_INVALID");
    let out = run_raw(&["inner", "--net", "deny", "--", "true"]);
    assert_failure(&out, 125, "SBX_ARGS_INVALID");
}

#[test]
fn unknown_option_is_reported_by_name() {
    let out = run_raw(&["inner", "--bogus", "--net", "deny", "--", TRUE]);
    assert_failure(&out, 125, "SBX_ARG_UNKNOWN");
    let expected = "stabledge-sandbox: SBX_ARG_UNKNOWN: --bogus\n";
    assert_eq!(stderr_text(&out), expected);
}

#[test]
fn rw_under_rx_is_args_error() {
    // 在解析阶段就拒绝，不会走到 Landlock，所以路径不必真的存在可写。
    let out = run_raw(&[
        "inner",
        "--rx",
        "/usr",
        "--rw",
        "/usr/local",
        "--net",
        "deny",
        "--",
        TRUE,
    ]);
    assert_failure(&out, 125, "SBX_ARGS_INVALID");
}

#[test]
fn missing_rule_path_is_landlock_error() {
    let out = run_sandboxed(["--ro", "/stabledge-sbx-no-such-dir"], TRUE, &[]);
    assert_failure(&out, 125, "SBX_LANDLOCK_FAILED");
    assert!(
        stderr_text(&out).contains("/stabledge-sbx-no-such-dir"),
        "说明里应带上路径：{}",
        stderr_text(&out)
    );
}

#[test]
fn cpu_limit_kills_busy_loop() {
    require(PYTHON);
    let out = run_sandboxed(
        ["--rlimit-cpu", "1"],
        PYTHON,
        &["-c", "while True:\n    pass\n"],
    );
    let signal = out.status.signal();
    assert!(
        matches!(signal, Some(libc::SIGXCPU) | Some(libc::SIGKILL)),
        "应被 SIGXCPU / SIGKILL 结束，实际 {:?}，stderr: {}",
        out.status,
        stderr_text(&out)
    );
}

#[test]
fn version_and_bad_invocations() {
    let out = run_raw(&["--version"]);
    assert_success(&out, "--version");
    assert_eq!(
        stdout_text(&out).trim(),
        format!("stabledge-sandbox {}", env!("CARGO_PKG_VERSION"))
    );
    // run 不带参数、--version 带多余参数、不认识的子命令、没有子命令，都是参数错误。
    // probe 见 tests/probe.rs。
    let cases: [&[&str]; 4] = [&["run"], &["--version", "x"], &["bogus"], &[]];
    for args in cases {
        assert_failure(&run_raw(args), 125, "SBX_ARGS_INVALID");
    }
}
