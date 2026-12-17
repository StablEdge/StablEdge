//! oneshot 子进程构造：按 shell 种类包装命令，并拦截 PowerShell 下不安全的
//! `python -c "\"...\""` 写法。从 `shell.rs` 拆出，保持路由文件只做编排。

mod ps_exit;
mod ps_status;

use crate::security::exec::OneshotOutput;
use crate::terminal::outcome::{annotate, ShellOutcome};
use crate::terminal::TerminalShellKind;
pub(super) use ps_status::StatusFile;

pub(super) const POWERSHELL_PYTHON_C_QUOTING_ERROR: &str =
    "POWERSHELL_PYTHON_C_QUOTING_UNSAFE: PowerShell 不使用反斜杠转义双引号；\
复杂 Python 请用单引号 here-string 管道执行：@'\n<python code>\n'@ | python -";

pub(super) fn has_unsafe_powershell_python_c(command: &str, shell: TerminalShellKind) -> bool {
    if shell != TerminalShellKind::PowerShell || !command.contains("\\\"") {
        return false;
    }
    let lower = command.to_ascii_lowercase();
    ["python -c \"", "python.exe -c \"", "python3 -c \""]
        .iter()
        .any(|marker| lower.contains(marker))
}

/// oneshot 进程：按解析出的 shell_kind 选择宿主程序。command line 的自定义
/// （含自定义可执行路径）只作用于交互式 persistent session；oneshot 固定走
/// 内置 powershell / cmd / bash 程序名，仅尊重 shell 种类选择。
///
/// PowerShell 另带一个状态旁路文件（[`ps_status`]），调用方要持有到进程结束后交给
/// [`annotate_oneshot`]；其余 shell 为 None。
pub(super) fn build_oneshot_command(
    shell_kind: TerminalShellKind,
    command: &str,
) -> (tokio::process::Command, Option<StatusFile>) {
    match shell_kind {
        TerminalShellKind::PowerShell => {
            // 不加收尾时 powershell.exe 只报最后一条的 `$?`，原生程序的退出码会丢失。
            let wrapped = ps_exit::powershell_oneshot_script(command);
            let mut c = crate::process::no_window::tokio_command("powershell");
            c.args(["-NoProfile", "-NonInteractive", "-Command", &wrapped]);
            let status = StatusFile::create();
            if let Some(file) = &status {
                c.env(ps_status::STATUS_ENV, file.path());
            }
            (c, status)
        }
        // /D 跳过 AutoRun，先切 UTF-8 代码页再执行命令；stderr 一并捕获。
        TerminalShellKind::Cmd => (build_cmd_oneshot(command), None),
        TerminalShellKind::Bash => {
            let mut c = crate::process::no_window::tokio_command("bash");
            c.args(["-c", command]);
            (c, None)
        }
    }
}

/// 本地 oneshot 自己退出时的 outcome：通用补充说明 + PowerShell 状态旁路文件的说明。
pub(super) fn annotate_oneshot(
    out: &OneshotOutput,
    shell_kind: TerminalShellKind,
    command: &str,
    status: Option<StatusFile>,
) -> ShellOutcome {
    let mut outcome = annotate::oneshot(out.exit_code, shell_kind, command, &out.stderr);
    annotate::powershell_status(&mut outcome, status.and_then(StatusFile::read), command);
    outcome
}

fn build_cmd_oneshot(command: &str) -> tokio::process::Command {
    let wrapped = format!("chcp 65001 >nul & {command}");
    let mut cmd = crate::process::no_window::tokio_command("cmd");

    #[cfg(target_os = "windows")]
    {
        // `Command::args(["/C", script])` 会按 Windows C argv 规则把 script
        // 内部双引号编码成 `\"`；cmd.exe 不把反斜杠视为转义符，最终会破坏
        // `git commit -m "hello world"`、`python -c "..."` 等参数边界。
        // raw_arg 保留 CMD 原生命令行语法，/S + 外层引号则明确 /C 的脚本边界。
        use std::os::windows::process::CommandExt;
        cmd.as_std_mut().raw_arg(format!(r#"/D /S /C "{wrapped}""#));
    }

    #[cfg(not(target_os = "windows"))]
    {
        // 正常流程不会在非 Windows 解析出 CMD；保留可编译的防御性回退。
        cmd.args(["/D", "/C", &wrapped]);
    }

    cmd
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;
    use crate::security::exec::{run_oneshot, OneshotError, SHELL_OUTPUT_MAX_BYTES};

    #[tokio::test]
    async fn cmd_oneshot_preserves_quoted_ascii_unicode_and_chaining() {
        let dir = tempfile::tempdir().expect("tempdir");
        let script = dir.path().join("quoted-args.cmd");
        std::fs::write(
            &script,
            concat!(
                "@echo off\r\n",
                "if not \"%~1\"==\"hello world\" exit /b 11\r\n",
                "if not \"%~2\"==\"测试中文\" exit /b 12\r\n",
                "echo args-ok\r\n",
            ),
        )
        .expect("write batch");

        let command = format!(
            r#""{}" "hello world" "测试中文" && echo chain-ok"#,
            script.display()
        );
        let mut cmd = build_cmd_oneshot(&command);
        cmd.current_dir(dir.path());
        let out = run_oneshot(cmd, 30, SHELL_OUTPUT_MAX_BYTES)
            .await
            .unwrap_or_else(|error| match error {
                OneshotError::Spawn(message) => panic!("spawn: {message}"),
                OneshotError::Wait(message) => panic!("wait: {message}"),
                OneshotError::Timeout(timeout) => panic!("timeout: {}", timeout.secs),
            });

        assert_eq!(out.exit_code, 0, "stderr={}", out.stderr);
        assert!(out.stdout.contains("args-ok"), "stdout={}", out.stdout);
        assert!(out.stdout.contains("chain-ok"), "stdout={}", out.stdout);
    }

    #[test]
    fn rejects_posix_escaped_python_c_before_powershell_can_split_it() {
        let command = r#"python -c "print(\"hello\")""#;
        assert!(has_unsafe_powershell_python_c(
            command,
            TerminalShellKind::PowerShell
        ));
        assert!(!has_unsafe_powershell_python_c(
            command,
            TerminalShellKind::Cmd
        ));
    }

    #[test]
    fn allows_powershell_here_string_python_stdin() {
        let command = "@'\nprint(\"hello\")\n'@ | python -";
        assert!(!has_unsafe_powershell_python_c(
            command,
            TerminalShellKind::PowerShell
        ));
    }
}
