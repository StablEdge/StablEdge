//! PowerShell oneshot 的退出码收尾（Q136-C18 项8 P0）。
//!
//! 背景：`powershell -Command` 跑完脚本、没遇到显式 `exit` 时，powershell.exe 自身的退出码
//! 只看最后一条语句的 `$?`：为假记 1，为真记 0，原生程序的 `$LASTEXITCODE` 被丢掉。
//! 本机 PS 5.1 实测：`cmd /c exit 3` 得 1（真实码丢失）；原生程序往 stderr 写字并
//! `2>&1` 时，即使退出码是 0 也得 1（stderr 被包成 `RemoteException` 错误记录，`$?` 为假）；
//! 显式 `exit N` 原样保留（`exit 300` 得 300，不会被压成 1）。
//!
//! 与 `security/secret_env/remote/wrap.rs` 的 PowerShell 包装语义不同（那边是
//! 「本轮任一原生命令失败过就取它的码」），两者没有共用：远端那条路径不在本次改动范围，
//! 统一留给 0.4.6 的 ShellEndReason。

/// 追加在用户命令之后的收尾脚本。语义是「最后一条语句说了算」，与 bash 不加 `set -e`
/// 时一致：最后一条成功就是 0，前面失败过也不追溯。因此 `cmd /c exit 3; Write-Output ok`
/// 得 0，这是有意的。
///
/// - 第一条语句必须读 `$?`，它只反映紧挨着的上一条语句（即用户命令的最后一条）。
/// - `$?` 为假时才采信 `$LASTEXITCODE`：它只在原生程序退出时更新，可能是更早一条原生
///   命令留下的旧值；只在「最后一条确实失败」时用它，成功与否的判定始终来自最后一条，
///   旧值最多影响非零码的具体数值（`cmd /c exit 3; Get-Item 不存在` 得 3 而不是 1）。
/// - `$LASTEXITCODE` 为 -1 记 0：原生程序接在 `Select-Object -First N` 这类提前停止的管道里时，
///   PowerShell 取够行后把它强行结束，留下 -1（本机 5.1 实测
///   `git ls-files | Select-Object -First 5` 得 -1，即 4294967295）。这是「管道被掐断」而不是命令失败；
///   真有原生程序主动返回 -1 的情况极少，误报成功的代价可接受，0.4.6 的 ShellEndReason
///   再给出「码被折叠」的标注。`cmd /c exit 5 | Out-Null` 仍得 5，不受影响。
/// - `$?` 为假、`$LASTEXITCODE` 为 0 且最近的错误是 `RemoteException`：这是 5.1 把原生程序
///   的 stderr 当错误记录的副作用，原生程序本身成功，记 0。
/// - 其余失败（cmdlet 报错、`throw` 之外的非终止错误）记 1。终止错误与解析错误让脚本整体
///   停下，收尾不执行，powershell.exe 自己记 1，结论相同。
/// - 读完 `$?` 再 `Set-StrictMode -Off`：用户若开了严格模式，读未赋值的 `$LASTEXITCODE`
///   会报错。
/// - 用户命令里的 `exit N` 让进程当场退出，收尾不执行，N 原样保留。
///
/// 防吞没：开头两个换行，用户命令以 `#` 注释或行尾反引号续行结尾时，注释与续行都止于
/// 空行，收尾仍是独立语句。正文不含引号、`'@` / `"@`、`#>`，用户命令里未闭合的字符串、
/// here-string 或块注释不会被收尾「补全」成合法脚本：整段按解析错误失败、什么都不执行。
///
/// PS 7.2+ 的 `$?` 对原生命令同样反映退出码（非零即假），语义不变；oneshot 固定调用
/// `powershell`（5.1），只在 5.1 上实测过。
///
/// 先算出退出码、再把 `$?` 与 `$LASTEXITCODE` 写进状态文件（[`super::ps_status`]）、最后只 `exit` 一次：
/// 写文件在判定之后，即使写失败进了 `$Error` 也不会影响 `RemoteException` 那条判断。
pub(super) const POWERSHELL_EXIT_EPILOGUE: &str = concat!(
    "\n\n",
    "$__stabledgeOk = $?\n",
    "Set-StrictMode -Off\n",
    "$__stabledgeCode = $LASTEXITCODE\n",
    "$__stabledgeExit = 1\n",
    "if ($__stabledgeOk) { $__stabledgeExit = 0 }\n",
    "elseif ($__stabledgeCode -eq -1) { $__stabledgeExit = 0 }\n",
    "elseif ($__stabledgeCode) { $__stabledgeExit = $__stabledgeCode }\n",
    "elseif ($Error.Count -gt 0 -and $Error[0].Exception -is [System.Management.Automation.RemoteException]) { $__stabledgeExit = 0 }\n",
    "if ($env:STABLEDGE_PS_STATUS) { try { [IO.File]::WriteAllLines($env:STABLEDGE_PS_STATUS, [string[]]@($__stabledgeOk, $__stabledgeCode)) } catch { } }\n",
    "exit $__stabledgeExit\n",
);

/// oneshot 传给 `-Command` 的完整脚本：UTF-8 前导 + 退出事件钩子 + 用户命令 + 退出码收尾。
pub(super) fn powershell_oneshot_script(command: &str) -> String {
    format!(
        "{}; {}; {command}{POWERSHELL_EXIT_EPILOGUE}",
        crate::process::powershell_utf8::powershell_utf8_preamble(),
        super::ps_status::POWERSHELL_EXITING_HOOK,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn script_keeps_preamble_command_and_ends_with_epilogue() {
        let script = powershell_oneshot_script("Write-Output hi");
        let preamble = crate::process::powershell_utf8::powershell_utf8_preamble();
        let hook = super::super::ps_status::POWERSHELL_EXITING_HOOK;
        assert!(script.starts_with(&format!("{preamble}; {hook}; Write-Output hi")));
        assert!(script.ends_with(POWERSHELL_EXIT_EPILOGUE));
    }

    #[test]
    fn trailing_comment_cannot_swallow_epilogue() {
        let script = powershell_oneshot_script("cmd /c exit 3 # 行尾注释");
        let (head, tail) = script
            .split_once("# 行尾注释")
            .expect("comment kept verbatim");
        assert!(head.ends_with("cmd /c exit 3 "));
        assert!(tail.starts_with("\n\n$__stabledgeOk = $?\n"), "{tail:?}");
    }

    #[test]
    fn epilogue_never_closes_unterminated_user_syntax() {
        for token in ["'", "\"", "'@", "\"@", "#>", ";"] {
            assert!(
                !POWERSHELL_EXIT_EPILOGUE.contains(token),
                "epilogue must not contain {token:?}"
            );
        }
    }

    #[test]
    fn epilogue_reads_status_before_anything_else() {
        let first = POWERSHELL_EXIT_EPILOGUE
            .trim_start_matches('\n')
            .lines()
            .next()
            .expect("first line");
        assert_eq!(first, "$__stabledgeOk = $?");
    }
}

#[cfg(all(test, target_os = "windows"))]
mod windows_exec_tests {
    use super::super::{annotate_oneshot, build_oneshot_command};
    use crate::security::exec::{run_oneshot, OneshotError, OneshotOutput, SHELL_OUTPUT_MAX_BYTES};
    use crate::terminal::constants::POWERSHELL_ERROR_RECORD_MARKER;
    use crate::terminal::TerminalShellKind;

    const TIMEOUT_SECS: u64 = 60;
    const MISSING_PATH: &str = "C:\\__stabledge_q136_c18_missing__\\nope.txt";

    /// 返回 `(退出码, stdout, 便于断言失败时排查的完整日志)`。
    async fn exit_code_of(command: &str) -> (i32, String, String) {
        let dir = tempfile::tempdir().expect("tempdir");
        exit_code_in(command, dir.path()).await
    }

    /// 同 `exit_code_of`，但在指定目录里跑（需要 git 仓库的用例）。
    async fn exit_code_in(command: &str, cwd: &std::path::Path) -> (i32, String, String) {
        let out = output_in(command, cwd).await;
        let log = format!("stdout={} stderr={}", out.stdout, out.stderr);
        (out.exit_code, out.stdout, log)
    }

    /// 在 `cwd` 里跑一条 PowerShell oneshot，返回完整输出（含 stderr）。
    async fn output_in(command: &str, cwd: &std::path::Path) -> OneshotOutput {
        let (mut cmd, _status) = build_oneshot_command(TerminalShellKind::PowerShell, command);
        cmd.current_dir(cwd);
        run_oneshot(cmd, TIMEOUT_SECS, SHELL_OUTPUT_MAX_BYTES)
            .await
            .unwrap_or_else(|error| match error {
                OneshotError::Spawn(message) => panic!("spawn: {message}"),
                OneshotError::Wait(message) => panic!("wait: {message}"),
                OneshotError::Timeout(timeout) => panic!("timeout: {}", timeout.secs),
            })
    }

    #[tokio::test]
    async fn native_failure_keeps_its_exit_code() {
        let (code, _, log) = exit_code_of("cmd /c exit 3").await;
        assert_eq!(code, 3, "{log}");
    }

    #[tokio::test]
    async fn cmdlet_failure_is_one() {
        let (code, _, log) = exit_code_of(&format!("Get-Item '{MISSING_PATH}'")).await;
        assert_eq!(code, 1, "{log}");
    }

    #[tokio::test]
    async fn normal_completion_is_zero() {
        let (code, stdout, log) = exit_code_of("Write-Output hi").await;
        assert_eq!(code, 0, "{log}");
        assert!(stdout.contains("hi"), "{log}");
    }

    /// 「最后一条语句说了算」：前面的原生失败不追溯，与 bash 不加 `set -e` 一致。
    #[tokio::test]
    async fn native_failure_then_successful_cmdlet_is_zero() {
        let (code, stdout, log) = exit_code_of("cmd /c exit 3; Write-Output ok").await;
        assert_eq!(code, 0, "{log}");
        assert!(stdout.contains("ok"), "{log}");
    }

    #[tokio::test]
    async fn explicit_exit_is_preserved() {
        let (code, stdout, log) =
            exit_code_of("Write-Output before-exit; exit 5; Write-Output after-exit").await;
        assert_eq!(code, 5, "{log}");
        assert!(stdout.contains("before-exit"), "{log}");
        assert!(!stdout.contains("after-exit"), "{log}");
    }

    #[tokio::test]
    async fn trailing_comment_still_reports_native_code() {
        let (code, _, log) = exit_code_of("cmd /c exit 3 # 行尾注释").await;
        assert_eq!(code, 3, "{log}");
    }

    /// 5.1 把原生程序的 stderr 包成错误记录，`$?` 为假，但程序本身退出码是 0。
    #[tokio::test]
    async fn native_stderr_with_zero_exit_is_zero() {
        let (code, _, log) = exit_code_of("cmd /c \"echo warn 1>&2\" 2>&1").await;
        assert_eq!(code, 0, "{log}");
    }

    #[tokio::test]
    async fn unterminated_string_fails_without_running() {
        let (code, stdout, log) = exit_code_of("Write-Output 'never-printed").await;
        assert_eq!(code, 1, "{log}");
        assert!(!stdout.contains("never-printed"), "{log}");
    }

    /// 管道被 `Select-Object -First` 提前掐断时原生程序留下 -1，收尾按成功记 0。
    /// 需要 git 仓库：用 crate 目录（本身在仓库里）作工作目录。
    #[tokio::test]
    async fn pipeline_cut_by_select_first_is_zero() {
        let repo = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let (code, stdout, log) = exit_code_in("git ls-files | Select-Object -First 5", repo).await;
        assert_eq!(code, 0, "{log}");
        assert!(!stdout.trim().is_empty(), "{log}");
    }

    /// -1 归零只针对 -1：管道末端吞掉输出时，原生程序真实的非零码照旧保留。
    #[tokio::test]
    async fn native_failure_piped_to_out_null_keeps_code() {
        let (code, _, log) = exit_code_of("cmd /c exit 5 | Out-Null").await;
        assert_eq!(code, 5, "{log}");
    }

    /// 非终止错误后接成功语句：退出码按「最后一条说了算」仍是 0，但 stderr 带错误记录，
    /// annotate 判疑似失败。同时锁住「错误记录标签不随系统语言翻译」这一前提。
    #[tokio::test]
    async fn non_terminating_error_then_success_is_suspected_failure() {
        let command = format!("Remove-Item '{MISSING_PATH}'; Write-Output DONE");
        let dir = tempfile::tempdir().expect("tempdir");
        let out = output_in(&command, dir.path()).await;
        let log = format!("stdout={} stderr={}", out.stdout, out.stderr);
        assert_eq!(out.exit_code, 0, "{log}");
        assert!(out.stdout.contains("DONE"), "{log}");
        assert!(out.stderr.contains(POWERSHELL_ERROR_RECORD_MARKER), "{log}");
        let outcome = annotate_oneshot(&out, TerminalShellKind::PowerShell, &command, None);
        assert!(outcome.suspected_failure, "{log}");
    }
}
