//! `shell_integration.rs` 的单元测试：PowerShell 集成脚本的内容、Bash 集成脚本读的环境变量。

use super::*;

#[test]
fn powershell_integration_contains_preloaded_command() {
    let history = vec!["git status".to_string()];
    let shell = build(
        std::env::temp_dir().as_path(),
        TerminalShellKind::PowerShell,
        TerminalOwner::User,
        &history,
    )
    .expect("integration");
    assert!(shell.argv.iter().any(|arg| arg == "-EncodedCommand"));
    let script = powershell_script(TerminalOwner::User, &history);
    assert!(script.contains("Z2l0IHN0YXR1cw=="));
    assert!(script.contains("$PSStyle.OutputRendering = 'Ansi'"));
}

#[test]
fn powershell_integration_avoids_escape_unsupported_by_windows_powershell() {
    let script = powershell_script(TerminalOwner::User, &[]);
    assert!(!script.contains("`e"));
    assert!(script.contains("[char]27"));
}

#[test]
fn powershell_integration_reports_native_exit_code_with_a_source() {
    let script = powershell_script(TerminalOwner::Agent, &[]);
    assert!(script.contains("$__stabledgeNative = $global:LASTEXITCODE"));
    assert!(script.contains("633;D;stabledge;$__stabledgeCode;$__stabledgeSource"));
    assert!(script.contains(&format!(
        "$__stabledgeSource = '{}'",
        super::super::command_marker::SOURCE_COLLAPSED
    )));
    assert!(
        !script.contains("$global:LASTEXITCODE ="),
        "the prompt must not overwrite the user's $LASTEXITCODE"
    );
    assert!(script.contains(&format!(
        "$__stabledgeSource = '{}'",
        super::super::command_marker::SOURCE_CD_STOPPED
    )));
}

#[test]
fn cd_guard_is_only_installed_for_agent_sessions() {
    use crate::process::powershell_utf8::{POWERSHELL_CD_GUARD, POWERSHELL_CD_STOP_ERROR_ID};
    let agent = powershell_script(TerminalOwner::Agent, &[]);
    let user = powershell_script(TerminalOwner::User, &[]);
    assert!(agent.contains(POWERSHELL_CD_GUARD));
    assert!(!user.contains("Set-Location','Push-Location"));
    assert!(
        POWERSHELL_INTEGRATION_BASE.contains(&format!("-match '{POWERSHELL_CD_STOP_ERROR_ID}'"))
    );
}

#[test]
fn powershell_utf8_setup_only_applies_to_agent_sessions() {
    let user = powershell_script(TerminalOwner::User, &[]);
    let agent = powershell_script(TerminalOwner::Agent, &[]);
    assert!(!user.contains("OutputEncoding") && !user.contains("PSDefaultParameterValues"));
    assert!(agent.contains("[Console]::OutputEncoding"));
    assert!(agent.contains("PSDefaultParameterValues"));
}

#[test]
fn test_builds_keep_powershell_off_host_profile_and_history() {
    for owner in [TerminalOwner::User, TerminalOwner::Agent] {
        let shell = build(
            std::env::temp_dir().as_path(),
            TerminalShellKind::PowerShell,
            owner,
            &[],
        )
        .expect("integration");
        let no_profile = shell.argv.iter().filter(|arg| *arg == "-NoProfile");
        assert_eq!(no_profile.count(), 1, "{owner:?}");
        let script = powershell_script(owner, &[]);
        assert!(script.starts_with("Set-PSReadLineOption -HistorySavePath (Join-Path $PWD"));
    }
}

#[test]
fn bash_resource_emits_markers_and_preloads_history() {
    let script = include_str!("../../resources/terminal/bash-integration.sh");
    assert!(script.contains("633;E;stabledge"));
    assert!(script.contains("PROMPT_COMMAND"));
    assert!(script.contains("history -s"));
    assert!(script.contains(ENV_TERMINAL_HISTORY));
    assert!(script.contains(ENV_TERMINAL_HISTORY_FILE_OFF));
    assert_eq!(
        encode_history_lines(&["git status".to_string()]),
        "Z2l0IHN0YXR1cw=="
    );
}

#[test]
fn bash_env_keeps_agent_sessions_off_the_user_history_file() {
    fn names(owner: TerminalOwner, preload: &[String]) -> Vec<&'static str> {
        let env = bash_env(owner, preload);
        env.into_iter().map(|(name, _)| name).collect()
    }
    let preload = vec!["git status".to_string()];
    assert_eq!(
        names(TerminalOwner::Agent, &[]),
        [ENV_TERMINAL_HISTORY_FILE_OFF]
    );
    assert_eq!(names(TerminalOwner::User, &preload), [ENV_TERMINAL_HISTORY]);
    assert_eq!(
        names(TerminalOwner::Agent, &preload),
        [ENV_TERMINAL_HISTORY, ENV_TERMINAL_HISTORY_FILE_OFF]
    );
    assert!(names(TerminalOwner::User, &[]).is_empty());
}
