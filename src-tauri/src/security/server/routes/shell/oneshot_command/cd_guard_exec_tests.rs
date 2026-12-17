//! 真跑 powershell 的「Agent 的 cd 失败就停本行」用例（Q-47，Windows）：停下时码 1 + `hint=cd_failed`，
//! 显式 `-ErrorAction`、`try/catch`、脚本文件里的 cd、非默认 `$ErrorActionPreference` 都照写执行。

use super::super::{annotate_oneshot, build_oneshot_command};
use crate::security::exec::{run_oneshot, OneshotError, OneshotOutput, SHELL_OUTPUT_MAX_BYTES};
use crate::terminal::outcome::{CodeSource, ShellEndHint, ShellOutcome};
use crate::terminal::TerminalShellKind;
use std::path::Path;

const TIMEOUT_SECS: u64 = 60;
/// 只可能出现在真实输出里的标记（命令里写成拼接）。
const AFTER: &str = "AFTER_CD";
const AFTER_EXPR: &str = "('AFTER'+'_CD')";

async fn run_in(command: &str, cwd: &Path) -> (OneshotOutput, ShellOutcome, String) {
    let (mut cmd, status) = build_oneshot_command(TerminalShellKind::PowerShell, command);
    cmd.current_dir(cwd);
    let out = run_oneshot(cmd, TIMEOUT_SECS, SHELL_OUTPUT_MAX_BYTES)
        .await
        .unwrap_or_else(|error| match error {
            OneshotError::Spawn(message) => panic!("spawn: {message}"),
            OneshotError::Wait(message) => panic!("wait: {message}"),
            OneshotError::Timeout(timeout) => panic!("timeout: {}", timeout.secs),
        });
    let outcome = annotate_oneshot(&out, TerminalShellKind::PowerShell, command, status);
    let log = format!(
        "exit={} stdout={} stderr={} outcome={outcome:?}",
        out.exit_code, out.stdout, out.stderr
    );
    (out, outcome, log)
}

async fn run(command: &str) -> (OneshotOutput, ShellOutcome, String) {
    let dir = tempfile::tempdir().expect("tempdir");
    run_in(command, dir.path()).await
}

#[tokio::test]
async fn failed_cd_stops_the_rest_of_the_line() {
    for verb in [
        "cd",
        "Set-Location",
        "sl",
        "chdir",
        "pushd",
        "Push-Location",
    ] {
        let command = format!("{verb} nope_dir_x; Write-Output {AFTER_EXPR}");
        let (out, outcome, log) = run(&command).await;
        assert_eq!(out.exit_code, 1, "{verb}: {log}");
        assert!(!out.stdout.contains(AFTER), "{verb}: {log}");
        assert_eq!(outcome.hint, Some(ShellEndHint::CdFailed), "{verb}: {log}");
        assert_eq!(outcome.code_source, CodeSource::Process, "{verb}: {log}");
    }
}

#[tokio::test]
async fn failed_cd_also_stops_nested_blocks_and_later_lines() {
    for command in [
        format!("& {{ cd nope_dir_x; Write-Output {AFTER_EXPR} }}; Write-Output {AFTER_EXPR}"),
        format!("function f {{ cd nope_dir_x; Write-Output {AFTER_EXPR} }}; f"),
        format!("cd nope_dir_x\nWrite-Output {AFTER_EXPR}"),
        // 重定向错误流不再让它静默继续：要继续请显式写 -ErrorAction。
        format!("cd nope_dir_x 2>$null; Write-Output {AFTER_EXPR}"),
    ] {
        let (out, outcome, log) = run(&command).await;
        assert_eq!(out.exit_code, 1, "{command}: {log}");
        assert!(!out.stdout.contains(AFTER), "{command}: {log}");
        assert_eq!(
            outcome.hint,
            Some(ShellEndHint::CdFailed),
            "{command}: {log}"
        );
    }
}

#[tokio::test]
async fn explicit_error_action_and_handlers_run_as_written() {
    for command in [
        format!("cd nope_dir_x -ErrorAction SilentlyContinue; Write-Output {AFTER_EXPR}"),
        format!("cd nope_dir_x -ErrorAction Continue; Write-Output {AFTER_EXPR}"),
        format!("cd nope_dir_x -ea 0; Write-Output {AFTER_EXPR}"),
        format!(
            "$ErrorActionPreference = 'SilentlyContinue'; cd nope_dir_x; Write-Output {AFTER_EXPR}"
        ),
        format!("try {{ cd nope_dir_x }} catch {{ 'CAUGHT' }}; Write-Output {AFTER_EXPR}"),
    ] {
        let (out, outcome, log) = run(&command).await;
        assert_eq!(out.exit_code, 0, "{command}: {log}");
        assert!(out.stdout.contains(AFTER), "{command}: {log}");
        assert_ne!(
            outcome.hint,
            Some(ShellEndHint::CdFailed),
            "{command}: {log}"
        );
    }
    // 显式 Stop 同样是「停本行」，照样标注。
    let command = format!("cd nope_dir_x -ErrorAction Stop; Write-Output {AFTER_EXPR}");
    let (out, outcome, log) = run(&command).await;
    assert_eq!(out.exit_code, 1, "{log}");
    assert_eq!(outcome.hint, Some(ShellEndHint::CdFailed), "{log}");
}

#[tokio::test]
async fn successful_cd_and_cd_inside_script_files_are_untouched() {
    let dir = tempfile::tempdir().expect("tempdir");
    std::fs::create_dir(dir.path().join("sub")).expect("sub");
    std::fs::write(
        dir.path().join("s.ps1"),
        "cd nope_dir_x\nWrite-Output ('SCRIPT'+'_AFTER')\n",
    )
    .expect("script");
    let ok = format!("cd sub; Write-Output ((Split-Path -Leaf $PWD) + {AFTER_EXPR})");
    let (out, outcome, log) = run_in(&ok, dir.path()).await;
    assert_eq!(out.exit_code, 0, "{log}");
    assert!(out.stdout.contains(&format!("sub{AFTER}")), "{log}");
    assert_eq!(outcome.hint, None, "{log}");

    // 脚本文件不是 Agent 直接写的命令：里面的 cd 失败照旧只报错、继续往下跑。
    let script = "powershell -NoProfile -ExecutionPolicy Bypass -File .\\s.ps1; & .\\s.ps1";
    let (out, _, log) = run_in(script, dir.path()).await;
    assert_eq!(out.stdout.matches("SCRIPT_AFTER").count(), 2, "{log}");
}

/// 原生程序失败后 cd 失败：码是 cd 的 1，不拿原生码当说明。
#[tokio::test]
async fn cd_failure_after_native_failure_reports_the_cd() {
    let command = format!("cmd /c exit 3; cd nope_dir_x; Write-Output {AFTER_EXPR}");
    let (out, outcome, log) = run(&command).await;
    assert_eq!(out.exit_code, 1, "{log}");
    assert_eq!(outcome.hint, Some(ShellEndHint::CdFailed), "{log}");
    assert_eq!(outcome.last_native_code, None, "{log}");
}
