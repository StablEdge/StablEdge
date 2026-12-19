//! PowerShell/Bash Shell Integration 与原生命令历史预加载。

use super::bootstrap::default_shell_argv;
use super::constants::{
    BASH_INTEGRATION_RELATIVE_PATH, ENV_TERMINAL_HISTORY, ENV_TERMINAL_HISTORY_FILE_OFF,
    TERMINAL_HISTORY_FILE_OFF_VALUE,
};
use super::types::{TerminalOwner, TerminalShellKind};
use crate::process::powershell_utf8::powershell_utf8_preamble;
use crate::security::error::SecurityError;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::path::Path;

/// Windows PowerShell 5.1 不认 `` `e `` 转义（6.0 才有），ESC 必须写成 `[char]27`，
/// 否则 OSC 标记会以字面量 `e]633;…` 打到屏幕上。首个提示符对应的是这段
/// `-EncodedCommand` 脚本本身，只记下历史 id、不上报为用户命令。
///
/// 退出码：`$?` 为假时，若 `$LASTEXITCODE` 是非 0 整数且和上一个提示符时不同，就是这条命令里
/// 原生程序的真实码（标 `exact`）；否则（cmdlet 报错、或与上次同码分不清新旧）保守地报
/// 折叠的 1（标 `collapsed`，见 `command_marker::SOURCE_COLLAPSED`）。只读不写 `$LASTEXITCODE`，
/// 不影响用户自己查看它。
///
/// cd 停本行（agent 会话的前导把 cd 的默认 `-ErrorAction` 给成 Stop，见
/// `process::powershell_utf8::POWERSHELL_CD_GUARD`）：`$?` 为假、且本行新增的最近一条错误是 cd 的
/// `ActionPreferenceStopException` → 报 1 并标 `cd_stopped`（`command_marker::SOURCE_CD_STOPPED`）。
/// 用户会话没有守卫，只有用户自己写 `-ErrorAction Stop` 时才会这样标（同样是本行被停下）。
const POWERSHELL_INTEGRATION_BASE: &str = r#"
if ($null -ne (Get-Variable PSStyle -ErrorAction SilentlyContinue)) {
  $PSStyle.OutputRendering = 'Ansi'
}
$global:__stabledgeEsc = [char]27
$global:__stabledgeLastHistoryId = $null
$global:__stabledgeSeenExit = $null
$global:__stabledgeSeenError = $null
$global:__stabledgeOriginalPrompt = $function:prompt
function global:prompt {
  $__stabledgeOk = $?
  $__stabledgeNative = $global:LASTEXITCODE
  $__stabledgeError = if ($global:Error.Count -gt 0) { $global:Error[0] } else { $null }
  $__stabledgeCdStopped = (-not $__stabledgeOk) -and ($__stabledgeError -is [System.Management.Automation.ActionPreferenceStopException]) -and (-not [object]::ReferenceEquals($__stabledgeError, $global:__stabledgeSeenError)) -and ([string]$__stabledgeError.ErrorRecord.FullyQualifiedErrorId -match ',Microsoft\.PowerShell\.Commands\.(Set|Push)LocationCommand$')
  $global:__stabledgeSeenError = $__stabledgeError
  $__stabledgeHistory = Get-History -Count 1 -ErrorAction SilentlyContinue
  $__stabledgeId = if ($null -ne $__stabledgeHistory) { $__stabledgeHistory.Id } else { -1 }
  if ($null -eq $global:__stabledgeLastHistoryId) {
    $global:__stabledgeLastHistoryId = $__stabledgeId
  } elseif ($__stabledgeId -ne $global:__stabledgeLastHistoryId) {
    $global:__stabledgeLastHistoryId = $__stabledgeId
    $__stabledgeEncoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($__stabledgeHistory.CommandLine))
    $__stabledgeSource = 'exact'
    if ($__stabledgeOk) {
      $__stabledgeCode = 0
    } elseif ($__stabledgeCdStopped) {
      $__stabledgeCode = 1
      $__stabledgeSource = 'cd_stopped'
    } elseif ($__stabledgeNative -is [int] -and $__stabledgeNative -ne 0 -and $__stabledgeNative -ne $global:__stabledgeSeenExit) {
      $__stabledgeCode = $__stabledgeNative
    } else {
      $__stabledgeCode = 1
      $__stabledgeSource = 'collapsed'
    }
    [Console]::Write("$($global:__stabledgeEsc)]633;E;stabledge;$__stabledgeEncoded`a")
    [Console]::Write("$($global:__stabledgeEsc)]633;D;stabledge;$__stabledgeCode;$__stabledgeSource`a")
  }
  $global:__stabledgeSeenExit = $__stabledgeNative
  if ($null -ne $global:__stabledgeOriginalPrompt) { & $global:__stabledgeOriginalPrompt } else { "PS $($executionContext.SessionState.Path.CurrentLocation)> " }
}
"#;

const POWERSHELL_HISTORY_ON_IDLE: &str = r#"
if ($global:__stabledgeHistorySeed.Count -gt 0) {
  $global:__stabledgeHistorySubscriber = Register-EngineEvent -SourceIdentifier PowerShell.OnIdle -Action {
    foreach ($__stabledgeItem in $global:__stabledgeHistorySeed) {
      try {
        $__stabledgeCommand = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($__stabledgeItem))
        [Microsoft.PowerShell.PSConsoleReadLine]::AddToHistory($__stabledgeCommand)
      } catch {}
    }
    Set-PSReadLineKeyHandler -Key UpArrow -Function PreviousHistory -ErrorAction SilentlyContinue
    Set-PSReadLineKeyHandler -Key DownArrow -Function NextHistory -ErrorAction SilentlyContinue
    $global:__stabledgeHistorySeed = $null
    [Console]::Write("$($global:__stabledgeEsc)]633;H;stabledge`a")
    if ($null -ne $global:__stabledgeHistorySubscriber) {
      Unregister-Event -SubscriptionId $global:__stabledgeHistorySubscriber.SubscriptionId -ErrorAction SilentlyContinue
      $global:__stabledgeHistorySubscriber = $null
    }
  }
}
"#;

pub(super) struct IntegratedShell {
    pub argv: Vec<String>,
    /// 只给这个 shell 的集成脚本读的环境变量。
    pub env: Vec<(&'static str, String)>,
}

pub(super) fn build(
    resource_dir: &Path,
    shell: TerminalShellKind,
    owner: TerminalOwner,
    preload_history: &[String],
) -> Result<IntegratedShell, SecurityError> {
    match shell {
        TerminalShellKind::PowerShell => {
            let utf16 = powershell_script(owner, preload_history)
                .encode_utf16()
                .flat_map(u16::to_le_bytes)
                .collect::<Vec<_>>();
            let mut argv = vec!["powershell.exe".into(), "-NoLogo".into()];
            if owner == TerminalOwner::Agent {
                argv.push("-NoProfile".into());
            }
            #[cfg(test)]
            host_isolation::skip_user_profile(&mut argv, owner);
            argv.extend([
                "-NoExit".into(),
                "-EncodedCommand".into(),
                STANDARD.encode(utf16),
            ]);
            Ok(IntegratedShell {
                argv,
                env: Vec::new(),
            })
        }
        // macOS 用户终端起 zsh（系统默认 shell），环境变量见 `bootstrap::build_shell_command`。
        #[cfg(target_os = "macos")]
        TerminalShellKind::Bash if owner == TerminalOwner::User => Ok(IntegratedShell {
            argv: super::zsh_integration::argv(),
            env: if preload_history.is_empty() {
                Vec::new()
            } else {
                vec![(ENV_TERMINAL_HISTORY, encode_history_lines(preload_history))]
            },
        }),
        TerminalShellKind::Bash => {
            let integration_path = resource_dir.join(BASH_INTEGRATION_RELATIVE_PATH);
            if !integration_path.is_file() {
                return Err(SecurityError::Validation(
                    "bundled Bash shell integration is missing".into(),
                ));
            }
            Ok(IntegratedShell {
                argv: vec![
                    "bash".into(),
                    "--rcfile".into(),
                    integration_path.to_string_lossy().into_owned(),
                    "-i".into(),
                ],
                env: bash_env(owner, preload_history),
            })
        }
        TerminalShellKind::Cmd => Ok(IntegratedShell {
            argv: default_shell_argv(shell, owner),
            env: Vec::new(),
        }),
    }
}

/// Bash 集成脚本读的环境变量：要预载的历史；智能体的终端另加一个，让它不读也不写用户的历史文件
/// （它跑过的命令不该出现在用户自己的 shell 历史里）。
fn bash_env(owner: TerminalOwner, preload_history: &[String]) -> Vec<(&'static str, String)> {
    let mut env = Vec::new();
    if !preload_history.is_empty() {
        env.push((ENV_TERMINAL_HISTORY, encode_history_lines(preload_history)));
    }
    if owner == TerminalOwner::Agent {
        env.push((
            ENV_TERMINAL_HISTORY_FILE_OFF,
            TERMINAL_HISTORY_FILE_OFF_VALUE.to_owned(),
        ));
    }
    env
}

pub(super) fn apply_env(
    command: &mut portable_pty::CommandBuilder,
    env: Vec<(&'static str, String)>,
) {
    for (name, value) in env {
        command.env(name, value);
    }
}

/// 用户终端保持系统代码页：控制台按代码页转码 C 程序等的窄字节输出，
/// 改成 65001 会让 GBK 源码编译出的程序输出变成 `�`，且事后无法还原。
fn powershell_script(owner: TerminalOwner, preload_history: &[String]) -> String {
    let encoded = preload_history
        .iter()
        .map(|command| format!("'{}'", STANDARD.encode(command.as_bytes())))
        .collect::<Vec<_>>()
        .join(",");
    let utf8 = match owner {
        TerminalOwner::Agent => powershell_utf8_preamble(),
        TerminalOwner::User => String::new(),
    };
    let script = format!(
        "{utf8}\n$global:__stabledgeHistorySeed = @({encoded})\n{POWERSHELL_INTEGRATION_BASE}{POWERSHELL_HISTORY_ON_IDLE}"
    );
    #[cfg(test)]
    let script = format!("{}{script}", host_isolation::history_path_prefix());
    script
}

/// 仅测试构建：本机 `$PROFILE` 与 PSReadLine 的 `ConsoleHost_history.txt` 是整台机器共享的
/// 状态。并发用例里 profile 加载（如 conda hook）会被拖过等待窗口，各会话还会互相把命令写进、
/// 读出同一个历史文件，上箭头召回的就不一定是本用例预载的命令。所以测试会话一律不加载
/// profile，历史文件改放到会话 cwd 下（用例的 cwd 都是随用例删除的临时目录）。
/// 预载 → `AddToHistory` → 上箭头召回这条路径不变，只是换了历史文件的位置。
#[cfg(test)]
mod host_isolation {
    use super::TerminalOwner;

    const HISTORY_FILE_NAME: &str = ".stabledge-test-psreadline-history.txt";

    pub(super) fn skip_user_profile(argv: &mut Vec<String>, owner: TerminalOwner) {
        if owner == TerminalOwner::User {
            argv.push("-NoProfile".into());
        }
    }

    /// 在首个提示符之前执行；PSReadLine 首次 ReadLine 时才读历史，所以会读到新路径。
    pub(super) fn history_path_prefix() -> String {
        format!("Set-PSReadLineOption -HistorySavePath (Join-Path $PWD.ProviderPath '{HISTORY_FILE_NAME}')\n")
    }
}

fn encode_history_lines(preload_history: &[String]) -> String {
    preload_history
        .iter()
        .map(|command| STANDARD.encode(command.as_bytes()))
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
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
        assert!(POWERSHELL_INTEGRATION_BASE
            .contains(&format!("-match '{POWERSHELL_CD_STOP_ERROR_ID}'")));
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
}
