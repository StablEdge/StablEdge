//! oneshot 进程树实跑（仅 Windows）：超时 / 取消结束孙进程，正常结束不碰后台进程。

use super::*;
use crate::process::tree_test_support::{ProbeExe, PROBE_PING_COUNT};

/// 超时用例的命令超时：取最短的整秒。
const TREE_TIMEOUT_SECS: u64 = 1;
/// 正常结束用例的超时：只是上限，命令本身不到一秒就结束。
const TREE_NORMAL_TIMEOUT_SECS: u64 = 30;
const PING_TARGET: &str = "127.0.0.1";

/// cmd 起一个 ping 孙进程并等它结束（cmd 是子进程，ping 是孙进程）。
fn cmd_with_grandchild(probe: &ProbeExe) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new("cmd");
    cmd.arg("/D")
        .arg("/C")
        .arg(&probe.path)
        .args(["-n", PROBE_PING_COUNT, PING_TARGET]);
    cmd
}

/// PowerShell 用 Start-Process 起后台进程后立即退出。
fn powershell_start_process(probe: &ProbeExe) -> tokio::process::Command {
    let script = format!(
        "Start-Process -FilePath '{}' -ArgumentList '-n','{PROBE_PING_COUNT}','{PING_TARGET}' -WindowStyle Hidden",
        probe.path.display()
    );
    let mut cmd = tokio::process::Command::new("powershell");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command", &script]);
    cmd
}

#[tokio::test]
async fn oneshot_timeout_terminates_grandchild() {
    let probe = ProbeExe::new("timeout");
    let run = tokio::spawn(run_oneshot(
        cmd_with_grandchild(&probe),
        TREE_TIMEOUT_SECS,
        SHELL_OUTPUT_MAX_BYTES,
    ));
    let grandchild = probe.wait_spawned().await;
    let res = run.await.expect("join");
    assert!(matches!(res, Err(OneshotError::Timeout(ref t)) if t.secs == TREE_TIMEOUT_SECS));
    grandchild.assert_gone();
}

#[tokio::test]
async fn oneshot_cancel_terminates_grandchild() {
    let probe = ProbeExe::new("cancel");
    let run = tokio::spawn(run_oneshot(
        cmd_with_grandchild(&probe),
        TREE_NORMAL_TIMEOUT_SECS,
        SHELL_OUTPUT_MAX_BYTES,
    ));
    let grandchild = probe.wait_spawned().await;
    // abort 等价于调用方的 future 被 drop（中断工具调用）。
    run.abort();
    let _ = run.await;
    grandchild.assert_gone();
}

#[tokio::test]
async fn oneshot_normal_exit_keeps_start_process_alive() {
    let probe = ProbeExe::new("detached");
    let res = run_oneshot(
        powershell_start_process(&probe),
        TREE_NORMAL_TIMEOUT_SECS,
        SHELL_OUTPUT_MAX_BYTES,
    )
    .await;
    assert!(matches!(res, Ok(ref out) if out.exit_code == 0));
    // 句柄 drop 时按 PID 结束，测试不留残留。
    let detached = probe.wait_spawned().await;
    detached.assert_alive();
}
