//! 配真启动器的端到端用例，全部 `#[ignore]`：要一份已被 AppArmor 放行建 user namespace 的
//! `stabledge-sandbox`，路径由环境变量给（和启动器自己的端到端测试同一个变量）。
//!
//! 运行：`STABLEDGE_SBX_E2E_BIN=<路径> cargo test --lib security::sandbox::linux::e2e_tests -- --ignored`
//!
//! 夹具的目录建在系统临时目录下，所以系统临时目录要在磁盘上（启动器拒绝内存文件系统上的
//! `--shm-dir`）。

use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};

/// 环境变量给的那份启动器；取法和整组上限、长驻 Worker 的端到端用例共用一份。
pub(super) use super::super::linux_e2e_support::real_launcher;
use super::super::linux_probe::ProbeGate;
use super::super::linux_test_support::{any_process_has, CallFixture};
use super::super::{SandboxCommand, SandboxError};
use super::{execute_with, SHM_DIR_NAME};
use crate::security::exec::OneshotOutput;

const BASH: &str = "/usr/bin/bash";
const SLEEP: &str = "/usr/bin/sleep";
const SHORT_TIMEOUT_SECS: u64 = 2;
/// 超时返回后，沙箱里的进程最多再等这么久必须消失。
const GONE_DEADLINE: Duration = Duration::from_secs(5);
const GONE_POLL: Duration = Duration::from_millis(50);
const SHM_FILE: &str = "host-e2e-probe";

pub(super) fn bash(call: &CallFixture, script: &str) -> SandboxCommand {
    SandboxCommand {
        program: PathBuf::from(BASH),
        args: vec!["-c".into(), script.into()],
        cwd: call.policy.writable_roots[0].clone(),
        env: vec![("SBX_E2E_VISIBLE".into(), "seen".into())],
    }
}

/// 用真启动器和一个新的探测结论执行一次。
async fn run(call: &CallFixture, command: SandboxCommand) -> Result<OneshotOutput, SandboxError> {
    execute_with(&real_launcher(), &ProbeGate::new(), command, &call.policy).await
}

#[tokio::test]
#[ignore = "需要已被 AppArmor 放行的启动器，见文件头"]
async fn script_runs_in_the_sandbox_and_returns_its_result() {
    let call = CallFixture::new();
    let script = "echo \"$SBX_E2E_VISIBLE\"; echo to-stderr >&2; echo kept > kept.txt; exit 7";
    let output = run(&call, bash(&call, script)).await.expect("run");
    assert_eq!(output.stdout, "seen\n");
    assert_eq!(output.stderr, "to-stderr\n");
    assert_eq!(output.exit_code, 7);
    let written = call.policy.writable_roots[0].join("kept.txt");
    let content = fs::read_to_string(written).expect("file in the workspace");
    assert_eq!(content, "kept\n");
}

#[tokio::test]
#[ignore = "需要已被 AppArmor 放行的启动器，见文件头"]
async fn sandbox_cannot_write_outside_its_writable_roots() {
    let call = CallFixture::new();
    let readonly = call.policy.readonly_roots[0].join("planted.txt");
    let script = format!("echo x > '{}'", readonly.display());
    let output = run(&call, bash(&call, &script)).await.expect("run");
    assert_ne!(output.exit_code, 0);
    assert!(!readonly.exists(), "只读根里不得出现新文件");
}

#[tokio::test]
#[ignore = "需要已被 AppArmor 放行的启动器，见文件头"]
async fn timeout_leaves_no_sandboxed_process_behind() {
    let mut call = CallFixture::new();
    call.policy.timeout_secs = SHORT_TIMEOUT_SECS;
    // 睡眠时长带上本进程号，当作在 /proc 里认这个进程的标记。
    let marker = format!("86400.{}", std::process::id());
    let command = SandboxCommand {
        program: PathBuf::from(SLEEP),
        args: vec![marker.clone().into()],
        cwd: call.policy.writable_roots[0].clone(),
        env: Vec::new(),
    };
    let result = run(&call, command).await;
    assert!(matches!(result, Err(SandboxError::Timeout)));

    let deadline = Instant::now() + GONE_DEADLINE;
    while any_process_has(&marker) {
        assert!(Instant::now() < deadline, "超时返回后沙箱里的进程还在");
        tokio::time::sleep(GONE_POLL).await;
    }
}

#[tokio::test]
#[ignore = "需要已被 AppArmor 放行的启动器，见文件头"]
async fn dev_shm_content_lands_in_the_call_temp_dir_and_goes_with_it() {
    let call = CallFixture::new();
    let script = format!("echo payload > /dev/shm/{SHM_FILE}");
    let output = run(&call, bash(&call, &script)).await.expect("run");
    assert_eq!(output.exit_code, 0, "stderr: {}", output.stderr);

    let temp_root = call.policy.temp_root.clone();
    let on_host = temp_root.join(SHM_DIR_NAME).join(SHM_FILE);
    let content = fs::read_to_string(on_host).expect("file in the host directory");
    assert_eq!(content, "payload\n");
    // 调用方删临时目录时，沙箱留在里面的东西要删得掉。
    drop(call);
    assert!(!temp_root.exists());
}

/// 带联网的调用：连得上本机回环、经得了代理、不能监听；不带联网的连不上。
#[path = "linux_net_e2e_tests.rs"]
mod net;
