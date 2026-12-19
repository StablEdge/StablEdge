use super::*;
use std::path::PathBuf;

#[test]
fn cmd_bootstrap_does_not_write_visible_initialization() {
    let cwd = PathBuf::from(r"\\?\D:\日常工作\崇远");
    let payload = bootstrap_terminal_start(&cwd, "", TerminalShellKind::Cmd, TerminalOwner::Agent);
    assert!(payload.is_empty());
}

#[test]
fn cmd_argv_runs_utf8_setup_before_prompt_is_visible() {
    let argv = build_cmd_argv(Some("cmd.exe /Q /D /K"), TerminalOwner::Agent).expect("argv");
    assert_eq!(argv.last().map(String::as_str), Some("chcp 65001 >nul"));
}

#[test]
fn user_shell_defaults_load_profiles_but_agent_defaults_remain_isolated() {
    assert_eq!(
        default_shell_argv(TerminalShellKind::PowerShell, TerminalOwner::User),
        vec!["powershell.exe", "-NoLogo", "-NoExit"]
    );
    assert_eq!(
        default_shell_argv(TerminalShellKind::PowerShell, TerminalOwner::Agent),
        vec!["powershell.exe", "-NoLogo", "-NoProfile", "-NoExit"]
    );
    assert_eq!(
        default_shell_argv(TerminalShellKind::Bash, TerminalOwner::User),
        vec!["bash", "-l", "-i"]
    );
}

#[test]
fn user_cmd_allows_autorun_but_agent_cmd_disables_it() {
    let user = build_cmd_argv(None, TerminalOwner::User).expect("user argv");
    let agent = build_cmd_argv(None, TerminalOwner::Agent).expect("agent argv");
    assert!(!user.iter().any(|arg| arg.eq_ignore_ascii_case("/D")));
    assert!(agent.iter().any(|arg| arg.eq_ignore_ascii_case("/D")));
}

#[test]
fn configured_agent_powershell_still_disables_profile() {
    let mut argv = vec![
        "pwsh.exe".to_string(),
        "-NoLogo".to_string(),
        "-NoExit".to_string(),
    ];
    enforce_agent_profile_isolation(
        &mut argv,
        TerminalOwner::Agent,
        TerminalShellKind::PowerShell,
    );
    assert!(argv
        .iter()
        .any(|arg| arg.eq_ignore_ascii_case("-NoProfile")));
}

#[test]
fn cmd_argv_strips_chcp_from_configured_k() {
    let argv = build_cmd_argv(
        Some(r#"cmd.exe /Q /D /K "chcp 65001 > nul""#),
        TerminalOwner::Agent,
    )
    .expect("argv");
    assert_eq!(argv, vec!["cmd.exe", "/Q", "/D", "/K", "chcp 65001 >nul"]);
}

#[test]
fn cmd_argv_preserves_non_chcp_k_tail() {
    let argv = build_cmd_argv(Some("cmd.exe /K echo hi"), TerminalOwner::Agent).expect("argv");
    assert_eq!(
        argv.last().map(String::as_str),
        Some("chcp 65001 >nul & echo hi")
    );
}

#[test]
fn cmd_argv_strips_chcp_but_keeps_following_tail() {
    let argv = build_cmd_argv(
        Some(r#"cmd.exe /K "chcp 65001 >nul & echo hi""#),
        TerminalOwner::Agent,
    )
    .expect("argv");
    assert_eq!(
        argv.last().map(String::as_str),
        Some("chcp 65001 >nul & echo hi")
    );
}

#[test]
fn powershell_bootstrap_skips_cd_on_windows() {
    let cwd = PathBuf::from(r"D:\日常工作\崇远");
    let payload = bootstrap_terminal_start(
        &cwd,
        "",
        TerminalShellKind::PowerShell,
        TerminalOwner::Agent,
    );
    assert!(payload.is_empty());
}

#[cfg(target_os = "windows")]
#[test]
fn windows_shells_submit_with_carriage_return_only() {
    let cwd = PathBuf::from(r"D:\ws");
    let payload = bootstrap_terminal_start(
        &cwd,
        "Get-Location",
        TerminalShellKind::PowerShell,
        TerminalOwner::Agent,
    );
    assert_eq!(payload, "Get-Location\r");
    assert_eq!(
        normalize_agent_input("a\nb\r\n", TerminalShellKind::PowerShell),
        "a\rb\r"
    );
    assert_eq!(
        normalize_agent_input("dir\n", TerminalShellKind::Cmd),
        "dir\r"
    );
    assert_eq!(
        normalize_agent_input("ls\n", TerminalShellKind::Bash),
        "ls\n"
    );
}

// mac 分支 M7：macOS / Linux 的 Agent Bash 不写 `cd`，见 `bootstrap_unix_tests.rs`（保护清单）。
#[cfg(target_os = "windows")]
#[test]
fn bootstrap_appends_user_command_after_cd_for_bash() {
    let cwd = PathBuf::from(r"C:\ws");
    let payload = bootstrap_terminal_start(
        &cwd,
        "echo hi",
        TerminalShellKind::Bash,
        TerminalOwner::Agent,
    );
    assert!(payload.contains("cd \"C:\\ws\"\n"));
    assert!(payload.ends_with("echo hi\n"));
}

/// U-07：用户 Bash 终端不写启动 `cd`（进程已在该目录启动，提前写的会被回显两遍），用户命令照跑；不分平台。
#[test]
fn user_bash_bootstrap_has_no_cd() {
    let cwd = PathBuf::from(r"C:\ws");
    let payload = bootstrap_terminal_start(
        &cwd,
        "echo hi",
        TerminalShellKind::Bash,
        TerminalOwner::User,
    );
    assert!(!payload.contains("cd "), "{payload:?}");
    assert_eq!(payload, "echo hi\n");
}

/// U-07：Bash 进程环境带 `CHERE_INVOKING=1`，登录式 Git Bash 不跳回主目录，cwd 就是工作目录。
#[test]
fn user_bash_env_keeps_invoking_directory() {
    let cwd = std::env::temp_dir();
    let command = build_shell_command(
        &cwd,
        &cwd,
        &cwd,
        TerminalOwner::User,
        TerminalShellKind::Bash,
        Some("bash -l -i"),
        &[],
    )
    .expect("command");
    assert_eq!(
        command.get_env(ENV_CHERE_INVOKING),
        Some(std::ffi::OsStr::new(CHERE_INVOKING_KEEP_CWD))
    );
    assert_eq!(command.get_cwd().map(PathBuf::from), Some(cwd));
}

/// Agent Bash 会话照写启动 `cd`：它跑完才报第一次「命令结束」。（mac 分支 M7：仅 Windows。）
#[cfg(target_os = "windows")]
#[test]
fn agent_bash_bootstrap_still_writes_cd() {
    let cwd = PathBuf::from(r"C:\ws");
    let payload = bootstrap_terminal_start(&cwd, "", TerminalShellKind::Bash, TerminalOwner::Agent);
    assert_eq!(payload, "cd \"C:\\ws\"\n");
}

/// PowerShell、CMD 两种 owner 都不写启动 `cd`，与改动前一致。
#[test]
fn powershell_and_cmd_bootstrap_unchanged_for_both_owners() {
    let cwd = PathBuf::from(r"D:\ws");
    for owner in [TerminalOwner::User, TerminalOwner::Agent] {
        for shell in [TerminalShellKind::PowerShell, TerminalShellKind::Cmd] {
            let payload = bootstrap_terminal_start(&cwd, "", shell, owner);
            assert!(payload.is_empty(), "{shell:?} {owner:?}: {payload:?}");
        }
    }
}
