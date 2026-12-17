use super::*;
use crate::terminal::outcome::ShellEndReason;

const PS: TerminalShellKind = TerminalShellKind::PowerShell;
const CMD: TerminalShellKind = TerminalShellKind::Cmd;
const BASH: TerminalShellKind = TerminalShellKind::Bash;

fn hint(code: i32, shell: TerminalShellKind, command: &str) -> Option<ShellEndHint> {
    oneshot(code, shell, command, "").hint
}

#[test]
fn shell_outcome_annotate_search_no_match_only_for_exit_one() {
    assert_eq!(
        hint(1, BASH, "grep -rn foo src"),
        Some(ShellEndHint::NoMatch)
    );
    assert_eq!(hint(1, PS, "rg foo"), Some(ShellEndHint::NoMatch));
    assert_eq!(
        hint(1, PS, "C:\\tools\\rg.exe foo"),
        Some(ShellEndHint::NoMatch)
    );
    assert_eq!(
        hint(1, CMD, "findstr /s foo *.txt"),
        Some(ShellEndHint::NoMatch)
    );
    assert_eq!(
        hint(1, BASH, "git grep -n foo"),
        Some(ShellEndHint::NoMatch)
    );
    assert_eq!(
        hint(1, BASH, "cat a | grep foo"),
        Some(ShellEndHint::NoMatch)
    );
    assert_eq!(hint(2, BASH, "grep foo missing.txt"), None);
    assert_eq!(hint(0, BASH, "grep foo a.txt"), None);
}

#[test]
fn shell_outcome_annotate_only_the_last_segment_decides() {
    assert_eq!(hint(1, BASH, "grep foo a; npm test"), None);
    assert_eq!(
        hint(1, BASH, "cd src && rg foo"),
        Some(ShellEndHint::NoMatch)
    );
}

#[test]
fn shell_outcome_annotate_diff_and_check_flags() {
    assert_eq!(
        hint(1, BASH, "git diff --quiet"),
        Some(ShellEndHint::HasDiff)
    );
    assert_eq!(
        hint(1, BASH, "git diff --exit-code HEAD"),
        Some(ShellEndHint::HasDiff)
    );
    assert_eq!(
        hint(1, BASH, "git diff --check"),
        Some(ShellEndHint::HasDiff)
    );
    assert_eq!(
        hint(1, PS, "npx prettier --check src"),
        Some(ShellEndHint::HasDiff)
    );
    assert_eq!(
        hint(1, BASH, "diff a.txt b.txt"),
        Some(ShellEndHint::HasDiff)
    );
    assert_eq!(hint(1, BASH, "git diff"), None);
    assert_eq!(hint(1, BASH, "npm test"), None);
}

#[test]
fn shell_outcome_annotate_cmd_chain() {
    assert_eq!(
        hint(0, CMD, "cd a & build.bat"),
        Some(ShellEndHint::CmdChain)
    );
    assert_eq!(hint(1, CMD, "a && b"), None);
    assert_eq!(hint(1, CMD, "echo a ^& b"), None);
    assert_eq!(hint(1, CMD, "echo \"a & b\""), None);
    assert_eq!(hint(1, PS, "cd a & b"), None);
    // 搜索提示优先：最后一段是 findstr、码为 1。
    assert_eq!(
        hint(1, CMD, "cd a & findstr x f"),
        Some(ShellEndHint::NoMatch)
    );
}

#[test]
fn shell_outcome_annotate_powershell_one_is_collapsed() {
    let collapsed = oneshot(1, PS, "Get-Item nope", "");
    assert_eq!(collapsed.code_source, CodeSource::Collapsed);
    assert_eq!(collapsed.reason, ShellEndReason::Exited);
    assert_eq!(
        oneshot(3, PS, "cmd /c exit 3", "").code_source,
        CodeSource::Process
    );
    assert_eq!(
        oneshot(1, BASH, "false", "").code_source,
        CodeSource::Process
    );
    assert_eq!(
        oneshot(1, PS, "rg foo", "").code_source,
        CodeSource::Process
    );
}

#[test]
fn shell_outcome_annotate_suspected_failure_is_conservative() {
    let traceback = "Traceback (most recent call last):\n  File \"x.py\"\nValueError";
    assert!(oneshot(0, PS, "python x.py", traceback).suspected_failure);
    assert!(oneshot(0, BASH, "cargo build", "error[E0425]: cannot find value").suspected_failure);
    assert!(oneshot(0, CMD, "build.bat", "  编译失败").suspected_failure);
    // 非 0 退出码、只在 stdout 里、不在行首、搜索命令：都不判。
    assert!(!oneshot(1, BASH, "python x.py", traceback).suspected_failure);
    assert!(
        !oneshot(0, BASH, "pip install x", "warning: something error: inline").suspected_failure
    );
    assert!(!oneshot(0, BASH, "grep -r error: .", "error: in file").suspected_failure);
    assert!(!oneshot(0, BASH, "ls", "").suspected_failure);
}

/// PS 5.1 `Remove-Item` 路径不存在时写到 stderr 的错误记录（本机中文 5.1 实测原文）。
const PS_REMOVE_ITEM_MISSING: &str = "Remove-Item : 找不到路径“C:\\__missing__\\x”，因为该路径不存在。\r\n\
所在位置 行:1 字符: 1\r\n\
+ Remove-Item 'C:\\__missing__\\x'; Write-Output DONE\r\n\
+ ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\r\n    \
+ CategoryInfo          : ObjectNotFound: (C:\\__missing__\\x:String) [Remove-Item], ItemNotFoundException\r\n    \
+ FullyQualifiedErrorId : PathNotFound,Microsoft.PowerShell.Commands.RemoveItemCommand\r\n";

/// 原生程序写 stderr 被 5.1 包成的错误记录：程序本身退出码 0。
const PS_NATIVE_STDERR: &str = "cmd : warn\r\n\
所在位置 行:1 字符: 1\r\n\
+ cmd /c \"echo warn 1>&2\" 2>&1\r\n\
+ ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\r\n    \
+ CategoryInfo          : NotSpecified: (warn :String) [], RemoteException\r\n    \
+ FullyQualifiedErrorId : NativeCommandError\r\n";

#[test]
fn shell_outcome_annotate_powershell_error_record_is_suspected() {
    let command = "Remove-Item 'C:\\__missing__\\x'; Write-Output DONE";
    let outcome = oneshot(0, PS, command, PS_REMOVE_ITEM_MISSING);
    assert!(outcome.suspected_failure);
    // 退出码语义不变：只加提示键，码与来源照旧。
    assert_eq!(outcome.code, Some(0));
    assert_eq!(outcome.code_source, CodeSource::Process);
    // 非 0 退出码本身已说明失败，不再标注。
    assert!(!oneshot(1, PS, command, PS_REMOVE_ITEM_MISSING).suspected_failure);
}

#[test]
fn shell_outcome_annotate_powershell_native_stderr_is_not_suspected() {
    let command = "cmd /c \"echo warn 1>&2\" 2>&1";
    assert!(!oneshot(0, PS, command, PS_NATIVE_STDERR).suspected_failure);
}

#[test]
fn shell_outcome_annotate_plain_stderr_and_other_shells_unchanged() {
    let plain = "warn: deprecated option\r\nprogress 100%\r\n";
    assert!(!oneshot(0, PS, "npm install", plain).suspected_failure);
    // PowerShell 错误记录标记只对 PowerShell 生效，Bash / CMD 照旧。
    assert!(!oneshot(0, BASH, "pwsh -c x", PS_REMOVE_ITEM_MISSING).suspected_failure);
    assert!(!oneshot(0, CMD, "powershell -c x", PS_REMOVE_ITEM_MISSING).suspected_failure);
    // 原有强标记在 PowerShell 下仍然生效。
    assert!(oneshot(0, PS, "cargo build", "error: could not compile").suspected_failure);
}

#[test]
fn shell_outcome_annotate_fields_serialize_only_when_set() {
    let plain = serde_json::to_value(oneshot(0, BASH, "ls", "")).expect("json");
    assert!(plain.get("hint").is_none());
    assert!(plain.get("suspected_failure").is_none());
    let noted = serde_json::to_value(oneshot(1, BASH, "rg x", "")).expect("json");
    assert_eq!(noted["hint"], "no_match");
}
