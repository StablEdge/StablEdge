//! 真跑 powershell 的状态旁路文件用例（Windows）：裸 `exit`、末句成功掩盖原生失败、各种不该标注的情况。

use super::super::{annotate_oneshot, build_oneshot_command};
use crate::security::exec::{run_oneshot, OneshotError, OneshotOutput, SHELL_OUTPUT_MAX_BYTES};
use crate::terminal::outcome::{ShellEndHint, ShellOutcome};
use crate::terminal::TerminalShellKind;

const TIMEOUT_SECS: u64 = 60;

/// 与路由一致：建命令（带状态文件）→ 执行 → 补说明。
async fn run_annotated(command: &str) -> (OneshotOutput, ShellOutcome, String) {
    let dir = tempfile::tempdir().expect("tempdir");
    let (mut cmd, status) = build_oneshot_command(TerminalShellKind::PowerShell, command);
    cmd.current_dir(dir.path());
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

/// 例 2：脚本自己判了失败却用不带码的 `exit` 结束。退出码仍是 0，标疑似失败并带原生码。
#[tokio::test]
async fn bare_exit_after_native_failure_is_flagged() {
    let command = "cmd /c exit 3; if ($LASTEXITCODE -ne 0) { Write-Output 编译失败; exit }";
    let (out, outcome, log) = run_annotated(command).await;
    assert_eq!(out.exit_code, 0, "{log}");
    assert!(out.stdout.contains("编译失败"), "{log}");
    assert!(outcome.suspected_failure, "{log}");
    assert_eq!(outcome.hint, Some(ShellEndHint::BareExit), "{log}");
    assert_eq!(outcome.last_native_code, Some(3), "{log}");
}

/// 末句成功掩盖了原生失败：退出码按「最后一条说了算」仍是 0，只补说明、不判失败。
#[tokio::test]
async fn masked_native_failure_is_noted_not_flagged() {
    let (out, outcome, log) = run_annotated("cmd /c exit 3; Write-Output ok").await;
    assert_eq!(out.exit_code, 0, "{log}");
    assert!(!outcome.suspected_failure, "{log}");
    assert_eq!(outcome.hint, Some(ShellEndHint::NativeMasked), "{log}");
    assert_eq!(outcome.last_native_code, Some(3), "{log}");
}

/// 没有被掩盖的原生失败时什么都不标：正常结束、原生成功、显式 `exit N` / `exit 0`、
/// 终止错误、原生失败本身就是最后一条（退出码已是 3）、管道被 `Select -First` 掐断（-1）。
#[tokio::test]
async fn no_note_without_masked_native_failure() {
    for command in [
        "Write-Output ok",
        "cmd /c exit 0; Write-Output ok",
        "cmd /c exit 3; exit 5",
        "cmd /c exit 3; exit 0",
        "throw 'boom'",
        "cmd /c exit 3",
        "cmd /c \"echo a& echo b\" | Select-Object -First 1; Write-Output ok",
    ] {
        let (_, outcome, log) = run_annotated(command).await;
        assert_eq!(outcome.last_native_code, None, "{command}: {log}");
        assert!(
            !matches!(
                outcome.hint,
                Some(ShellEndHint::BareExit | ShellEndHint::NativeMasked)
            ),
            "{command}: {log}"
        );
    }
}

/// 状态文件不进任何输出：裸 `exit` 时 stdout / stderr 都是空的。
#[tokio::test]
async fn status_file_never_reaches_output() {
    let (out, outcome, log) = run_annotated("cmd /c exit 3; if ($LASTEXITCODE) { exit }").await;
    assert!(out.stdout.trim().is_empty(), "{log}");
    assert!(out.stderr.trim().is_empty(), "{log}");
    assert_eq!(outcome.hint, Some(ShellEndHint::BareExit), "{log}");
}

/// 用户开了严格模式也不影响收尾与退出事件写文件。
#[tokio::test]
async fn strict_mode_does_not_break_status_file() {
    let command = "Set-StrictMode -Version Latest; cmd /c exit 4; Write-Output ok";
    let (_, outcome, log) = run_annotated(command).await;
    assert_eq!(outcome.hint, Some(ShellEndHint::NativeMasked), "{log}");
    assert_eq!(outcome.last_native_code, Some(4), "{log}");
}
