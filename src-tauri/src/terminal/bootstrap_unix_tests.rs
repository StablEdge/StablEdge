//! mac 分支专属的 bootstrap 测试（保护清单 M7 / UTF-8 locale）：从 `bootstrap.rs` 原测试块拆出，
//! 0.4.6 合并时 domode 把测试挪到 `bootstrap_tests.rs`，mac 这几条放在这里以免碰 domode 文件。

use super::*;
use std::path::PathBuf;

#[test]
fn macos_locale_patched_when_launched_without_lang() {
    assert_eq!(
        macos_utf8_locale_env("", "", ""),
        vec![("LC_CTYPE", "en_US.UTF-8"), ("LANG", "en_US.UTF-8")]
    );
    assert_eq!(
        macos_utf8_locale_env("", "C", ""),
        vec![("LC_CTYPE", "en_US.UTF-8"), ("LANG", "en_US.UTF-8")]
    );
    // LANG 有值但不是 UTF-8：只补字符集，不改语言。
    assert_eq!(
        macos_utf8_locale_env("", "", "zh_CN"),
        vec![("LC_CTYPE", "en_US.UTF-8")]
    );
}

#[test]
fn macos_locale_untouched_when_already_utf8_or_lc_all_set() {
    assert!(macos_utf8_locale_env("", "", "zh_CN.UTF-8").is_empty());
    assert!(macos_utf8_locale_env("", "UTF-8", "").is_empty());
    assert!(macos_utf8_locale_env("", "en_US.utf8", "C").is_empty());
    assert!(macos_utf8_locale_env("C", "", "").is_empty());
}

/// M7：mac / Linux 上启动载荷只有用户命令本身——多一行 `cd` 就多一个「命令结束」标记，
/// 长命令还在跑 `wait(until=command_done)` 就返回。工作目录走环境变量。
#[test]
fn unix_bash_bootstrap_sends_only_the_command_and_passes_cwd_by_env() {
    let cwd = PathBuf::from("/tmp/ws \"q\"");
    for owner in [TerminalOwner::Agent, TerminalOwner::User] {
        let payload = bootstrap_terminal_start(&cwd, "npm test", TerminalShellKind::Bash, owner);
        assert_eq!(payload, "npm test\n");
        assert!(bootstrap_terminal_start(&cwd, "", TerminalShellKind::Bash, owner).is_empty());
    }

    let cmd = build_shell_command(
        Path::new("resources"),
        Path::new("."),
        &cwd,
        TerminalOwner::Agent,
        TerminalShellKind::Bash,
        None,
        &[],
    )
    .expect("bash command");
    assert_eq!(
        cmd.get_env(ENV_TERMINAL_CWD),
        Some(std::ffi::OsStr::new("/tmp/ws \"q\""))
    );
}
