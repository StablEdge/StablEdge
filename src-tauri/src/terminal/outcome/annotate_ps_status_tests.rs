//! [`powershell_status`]：状态旁路文件 → `bare_exit` / `native_masked` / `cd_failed` 说明（纯逻辑，不跑进程）。

use super::*;

const PS: TerminalShellKind = TerminalShellKind::PowerShell;

fn status(epilogue_ok: Option<bool>, native_code: Option<i32>) -> Option<PsExitStatus> {
    Some(PsExitStatus {
        epilogue_ok,
        native_code,
        cd_stopped: false,
    })
}

fn cd_stopped(native_code: Option<i32>) -> Option<PsExitStatus> {
    Some(PsExitStatus {
        epilogue_ok: None,
        native_code,
        cd_stopped: true,
    })
}

#[test]
fn cd_stop_is_a_real_one_with_a_hint() {
    let outcome = annotated(1, "cd nope; npm install", cd_stopped(None));
    assert_eq!(outcome.hint, Some(ShellEndHint::CdFailed));
    assert_eq!(
        (outcome.code, outcome.code_source),
        (Some(1), CodeSource::Process),
        "不再标 collapsed：1 就是 cd 失败"
    );
    assert!(!outcome.suspected_failure);
    // 早先的原生失败码不拿来当 last_native_code：打断本行的是 cd。
    let after_native = annotated(1, "cmd /c exit 3; cd nope", cd_stopped(Some(3)));
    assert_eq!(after_native.hint, Some(ShellEndHint::CdFailed));
    assert_eq!(after_native.last_native_code, None);
    // 退出码不是 1（例如 catch 里又 exit 7）：不标 cd。
    let other = annotated(7, "x", cd_stopped(None));
    assert_ne!(other.hint, Some(ShellEndHint::CdFailed));
}

fn annotated(code: i32, command: &str, file: Option<PsExitStatus>) -> ShellOutcome {
    let mut outcome = oneshot(code, PS, command, "");
    powershell_status(&mut outcome, file, command);
    outcome
}

#[test]
fn bare_exit_after_native_failure_is_suspected() {
    let outcome = annotated(
        0,
        "cmd /c exit 3; if ($LASTEXITCODE) { exit }",
        status(None, Some(3)),
    );
    assert_eq!(outcome.hint, Some(ShellEndHint::BareExit));
    assert!(outcome.suspected_failure);
    assert_eq!(outcome.last_native_code, Some(3));
    assert_eq!(outcome.code, Some(0), "退出码不改");
}

#[test]
fn masked_native_failure_is_only_noted() {
    let outcome = annotated(0, "cmd /c exit 3; 'ok'", status(Some(true), Some(3)));
    assert_eq!(outcome.hint, Some(ShellEndHint::NativeMasked));
    assert!(!outcome.suspected_failure);
    assert_eq!(outcome.last_native_code, Some(3));
}

#[test]
fn nothing_to_note() {
    let cases = [
        // 老宿主 / 没建出文件 / 文件为空。
        (0, "x", None),
        // 原生码 0、-1（管道被掐断）、拿不到。
        (0, "x; exit", status(None, Some(0))),
        (0, "x; exit", status(None, Some(-1))),
        (0, "x; exit", status(None, None)),
        (0, "x", status(Some(true), Some(-1))),
        // 退出码本就非零：真实码已经在 code 里。
        (5, "cmd /c exit 3; exit 5", status(None, Some(3))),
        (3, "cmd /c exit 3", status(Some(false), Some(3))),
        // 收尾跑了但最后一条失败（RemoteException 归零那条路）：不是「掩盖」。
        (
            0,
            "cmd /c \"echo w 1>&2\" 2>&1",
            status(Some(false), Some(3)),
        ),
    ];
    for (code, command, file) in cases {
        let outcome = annotated(code, command, file);
        assert_eq!(outcome.last_native_code, None, "{command} {file:?}");
        assert!(!outcome.suspected_failure, "{command} {file:?}");
        assert!(
            !matches!(
                outcome.hint,
                Some(ShellEndHint::BareExit | ShellEndHint::NativeMasked)
            ),
            "{command} {file:?}"
        );
    }
}

#[test]
fn explicit_exit_zero_is_respected() {
    for command in [
        "cmd /c exit 3; exit 0",
        "cmd /c exit 3; EXIT   0",
        "cmd /c exit 3; if ($x) { exit 0 }",
    ] {
        let outcome = annotated(0, command, status(None, Some(3)));
        assert_eq!(outcome.hint, None, "{command}");
        assert!(!outcome.suspected_failure, "{command}");
    }
    // `exit 0x1`、`$exit 0`、`exit 05` 之外的写法不误认。
    for command in [
        "cmd /c exit 3; exit",
        "cmd /c exit 3; $exit = 0; exit",
        "cmd /c exit 3; exit 0x1",
    ] {
        let outcome = annotated(0, command, status(None, Some(3)));
        assert_eq!(outcome.hint, Some(ShellEndHint::BareExit), "{command}");
    }
}
