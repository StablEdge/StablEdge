//! 本地 shell 的进程命令行构造与启动 bootstrap 载荷。
//!
//! 只服务本地 PTY 后端（SSH 后端由远端 shell 自带交互环境，cwd 经
//! `cd` bootstrap 注入，见 `backend_ssh`）。

use super::constants::{CHERE_INVOKING_KEEP_CWD, ENV_CHERE_INVOKING, ENV_TERMINAL_CWD};
use super::cwd::shell_path_display;
use super::shell_integration;
use super::types::{TerminalOwner, TerminalShellKind};
use crate::runtime_path::agent_shell_env_from_host;
use crate::security::error::SecurityError;
use portable_pty::CommandBuilder;
use std::path::Path;

pub(super) fn build_shell_command(
    resource_dir: &Path,
    user_root: &Path,
    cwd: &Path,
    owner: TerminalOwner,
    shell: TerminalShellKind,
    configured_command_line: Option<&str>,
    preload_history: &[String],
) -> Result<CommandBuilder, SecurityError> {
    let configured = configured_command_line
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let (argv, shell_env) = if shell == TerminalShellKind::Cmd && cfg!(target_os = "windows") {
        (build_cmd_argv(configured_command_line, owner)?, Vec::new())
    } else if let Some(line) = configured {
        let mut parsed = shell_words::split(line).map_err(|e| {
            SecurityError::Validation(format!("invalid terminal shell command line: {e}"))
        })?;
        enforce_agent_profile_isolation(&mut parsed, owner, shell);
        (parsed, Vec::new())
    } else {
        let integrated = shell_integration::build(resource_dir, shell, owner, preload_history)?;
        (integrated.argv, integrated.env)
    };
    let integrated_bash = shell == TerminalShellKind::Bash && configured.is_none();
    let (program, args) = argv
        .split_first()
        .ok_or_else(|| SecurityError::Validation("terminal shell command line is empty".into()))?;
    let mut cmd = CommandBuilder::new(program);
    cmd.args(args);
    cmd.cwd(cwd.as_os_str());
    shell_integration::apply_env(&mut cmd, shell_env);
    if shell == TerminalShellKind::Bash {
        // 登录式 Git Bash 不跳回主目录，工作目录只由上面的 cwd 决定（用户终端因此不再写 `cd`）。
        cmd.env(ENV_CHERE_INVOKING, CHERE_INVOKING_KEEP_CWD);
    }
    if integrated_bash && !cfg!(target_os = "windows") {
        // M7（mac 分支）：工作目录交给集成脚本静默切换，不再往 PTY 写 `cd` 行（见 `change_directory_payload`）。
        cmd.env(ENV_TERMINAL_CWD, shell_path_display(cwd));
    }
    // macOS 用户终端是 zsh（见 `shell_integration::build`）：指向宿主生成的 ZDOTDIR。
    #[cfg(target_os = "macos")]
    if integrated_bash && owner == TerminalOwner::User {
        super::zsh_integration::apply_env(&mut cmd)?;
    }
    // 告知 CLI 当前 PTY/xterm 的颜色能力。若没有这些变量，部分跨平台工具会把
    // 嵌入式终端误判成低能力或非彩色终端，从而主动移除 ANSI 色彩序列。
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("CLICOLOR", "1");
    cmd.env("TERM_PROGRAM", "StablEdge");
    cmd.env("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION"));
    #[cfg(target_os = "macos")]
    for (key, value) in macos_utf8_locale_env(
        &std::env::var("LC_ALL").unwrap_or_default(),
        &std::env::var("LC_CTYPE").unwrap_or_default(),
        &std::env::var("LANG").unwrap_or_default(),
    ) {
        cmd.env(key, value);
    }
    if owner == TerminalOwner::Agent {
        for (key, value) in agent_shell_env_from_host(resource_dir, user_root) {
            cmd.env(key, value);
        }
        cmd.env("PYTHONUTF8", "1");
        cmd.env("PYTHONIOENCODING", "utf-8");
    }
    for (key, value) in super::git_env::agent_git_env_from_process(owner) {
        cmd.env(key, value);
    }
    Ok(cmd)
}

/// macOS 兜底的 UTF-8 locale。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const MACOS_UTF8_LOCALE: &str = "en_US.UTF-8";

/// macOS：从 Finder / 程序坞启动的 App 没有 `LANG`，PTY 里的 bash 3.2 落到 C locale，
/// readline 会把中文 UTF-8 的每个高位字节当成 Meta 组合键（如 `目` = M-g M-ESC M-.，
/// 触发补全并插入上一条命令的末参数），中文输入被替换成别的内容。
/// 生效的字符集（LC_ALL > LC_CTYPE > LANG 中第一个非空值）不是 UTF-8 时补齐；
/// 显式设置了 LC_ALL 的不覆盖，尊重用户。Windows 走 `chcp 65001` / PowerShell UTF-8，不需要。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn macos_utf8_locale_env(
    lc_all: &str,
    lc_ctype: &str,
    lang: &str,
) -> Vec<(&'static str, &'static str)> {
    let effective = [lc_all, lc_ctype, lang]
        .into_iter()
        .map(str::trim)
        .find(|value| !value.is_empty())
        .unwrap_or("");
    let lower = effective.to_ascii_lowercase();
    if lower.contains("utf-8") || lower.contains("utf8") || !lc_all.trim().is_empty() {
        return Vec::new();
    }
    let mut patch = vec![("LC_CTYPE", MACOS_UTF8_LOCALE)];
    if lang.trim().is_empty() {
        patch.push(("LANG", MACOS_UTF8_LOCALE));
    }
    patch
}

/// Windows CMD：在 `/K` 启动命令中静默切换 UTF-8；工作目录直接交给
/// `CreateProcess`，避免 shell 可见后再向 PTY 注入 `chcp / cd / cls`。
fn build_cmd_argv(
    configured_command_line: Option<&str>,
    owner: TerminalOwner,
) -> Result<Vec<String>, SecurityError> {
    let parsed = if let Some(line) = configured_command_line
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        shell_words::split(line).map_err(|e| {
            SecurityError::Validation(format!("invalid terminal shell command line: {e}"))
        })?
    } else {
        default_shell_argv(TerminalShellKind::Cmd, owner)
    };
    let (program, rest) = parsed
        .split_first()
        .ok_or_else(|| SecurityError::Validation("terminal shell command line is empty".into()))?;
    let (mut head, existing_k) = extract_cmd_head_and_k_tail(rest);

    if !head.iter().any(|f| f.eq_ignore_ascii_case("/Q")) {
        head.insert(0, "/Q".into());
    }
    if owner == TerminalOwner::Agent && !head.iter().any(|f| f.eq_ignore_ascii_case("/D")) {
        head.push("/D".into());
    }

    let k_tail = strip_cmd_chcp_prefix(&existing_k);

    let mut argv = vec![program.clone()];
    argv.extend(head);
    argv.push("/K".into());
    let startup = if k_tail.is_empty() {
        "chcp 65001 >nul".to_string()
    } else {
        format!("chcp 65001 >nul & {k_tail}")
    };
    argv.push(startup);
    Ok(argv)
}

/// 从 `/K` tail 去掉 `chcp 65001`（改由 PTY bootstrap 与 `cd` 同条执行）。
fn strip_cmd_chcp_prefix(tail: &str) -> String {
    let mut remaining = tail.trim().to_string();
    while remaining.to_ascii_lowercase().contains("chcp") {
        let lower = remaining.to_ascii_lowercase();
        let Some(chcp_at) = lower.find("chcp") else {
            break;
        };
        let clause = &remaining[chcp_at..];
        let clause_lower = clause.to_ascii_lowercase();
        let mut end = clause.len();
        if let Some(i) = clause_lower.find(">nul") {
            end = i + 4;
        } else if let Some(i) = clause_lower.find("> nul") {
            end = i + 5;
        } else if let Some(i) = clause_lower.find('&') {
            end = i;
        }
        let after = clause[end..].trim().trim_start_matches('&').trim();
        let before = remaining[..chcp_at].trim_end_matches('&').trim();
        remaining = if before.is_empty() {
            after.to_string()
        } else if after.is_empty() {
            before.to_string()
        } else {
            format!("{before} & {after}")
        };
    }
    remaining.trim().trim_end_matches('&').trim().to_string()
}

/// 拆分 `/K` 或 `/C` 前的 flags 与之后的启动命令 tail。
fn extract_cmd_head_and_k_tail(argv: &[String]) -> (Vec<String>, String) {
    let pos = argv
        .iter()
        .position(|a| a.eq_ignore_ascii_case("/K") || a.eq_ignore_ascii_case("/C"));
    let Some(i) = pos else {
        return (argv.to_vec(), String::new());
    };
    let head = argv[..i].to_vec();
    let tail = if i + 1 < argv.len() {
        argv[i + 1..].join(" ")
    } else {
        String::new()
    };
    (head, tail)
}

fn enforce_agent_profile_isolation(
    argv: &mut Vec<String>,
    owner: TerminalOwner,
    shell: TerminalShellKind,
) {
    if owner != TerminalOwner::Agent || shell != TerminalShellKind::PowerShell {
        return;
    }
    if !argv
        .iter()
        .any(|arg| arg.eq_ignore_ascii_case("-NoProfile"))
    {
        argv.insert(1, "-NoProfile".into());
    }
}

pub(super) fn default_shell_argv(shell: TerminalShellKind, owner: TerminalOwner) -> Vec<String> {
    match shell {
        TerminalShellKind::PowerShell if owner == TerminalOwner::User => {
            vec!["powershell.exe".into(), "-NoLogo".into(), "-NoExit".into()]
        }
        TerminalShellKind::PowerShell => vec![
            "powershell.exe".into(),
            "-NoLogo".into(),
            "-NoProfile".into(),
            "-NoExit".into(),
        ],
        TerminalShellKind::Cmd if owner == TerminalOwner::User => {
            vec!["cmd.exe".into(), "/Q".into(), "/K".into()]
        }
        TerminalShellKind::Cmd => vec!["cmd.exe".into(), "/Q".into(), "/D".into(), "/K".into()],
        TerminalShellKind::Bash if owner == TerminalOwner::User => {
            vec!["bash".into(), "-l".into(), "-i".into()]
        }
        TerminalShellKind::Bash => vec!["bash".into(), "-i".into()],
    }
}

/// 终端启动时写入 PTY 的 bootstrap：按 shell 决定是否静默切目录，再跑用户命令。
pub(super) fn bootstrap_terminal_start(
    cwd: &Path,
    command: &str,
    shell: TerminalShellKind,
    owner: TerminalOwner,
) -> String {
    let mut payload = change_directory_payload(cwd, shell, owner).unwrap_or_default();
    if !command.trim().is_empty() {
        payload.push_str(&initial_payload(command, shell));
    }
    payload
}

/// 各 shell 的工作目录 bootstrap 策略独立：
/// - **CMD（Windows）**：`chcp` 已在进程 `/K` 启动命令中执行，工作目录由
///   `CreateProcess` 设置，不再向可见 PTY 写入初始化文本。
/// - **PowerShell**：CreateProcess cwd 即可，不再注入 `Set-Location`（避免污染提示符与续行 `>>`）。
/// - **Bash 用户终端**：不写。进程已在这个目录启动（`build_shell_command` 的 `cmd.cwd`），
///   登录式 Git Bash / MSYS2 靠 `CHERE_INVOKING` 不跳回主目录；而在 bash 起来之前写进去的 `cd`
///   会被终端和 readline 各回显一遍（U-07）。不分平台。
/// - **Bash Agent 会话（Windows）**：照写。它靠这条 `cd` 跑完报第一次「命令结束」，空闲回收和从游标 0
///   等命令结束都依赖它。
/// - **Bash Agent 会话（macOS / Linux，M7，mac 分支）**：不写 `cd` 行。可见的 `cd` 本身是一条命令，
///   它回到提示符时的「命令结束」标记会让 agent 的 `wait(until=command_done)` 在真正的命令
///   还在跑时就返回。工作目录改由 `STABLEDGE_TERMINAL_CWD` 交给集成脚本在 profile
///   之后静默切换（见 `build_shell_command` 与 `resources/terminal/bash-integration.sh`）。
fn change_directory_payload(
    cwd: &Path,
    shell: TerminalShellKind,
    owner: TerminalOwner,
) -> Option<String> {
    let path = shell_path_display(cwd);
    match shell {
        TerminalShellKind::Cmd if cfg!(target_os = "windows") => None,
        TerminalShellKind::PowerShell if cfg!(target_os = "windows") => None,
        TerminalShellKind::Bash if owner == TerminalOwner::User => None,
        TerminalShellKind::Bash if cfg!(target_os = "windows") => {
            Some(format!("cd \"{}\"\n", path.replace('"', "\\\"")))
        }
        _ => None,
    }
}

/// SSH 远端 shell 的启动 bootstrap：cd 到远端项目根，再跑用户命令。
/// 远端 shell 按 POSIX 语义处理（`cd` + `\n`），与本地 Bash 分支同口径。
pub(super) fn bootstrap_ssh_start(remote_cwd: &str, command: &str) -> String {
    let mut payload = format!("cd \"{}\"\n", remote_cwd.replace('"', "\\\""));
    if !command.trim().is_empty() {
        payload.push_str(command);
        payload.push('\n');
    }
    payload
}

fn initial_payload(command: &str, shell: TerminalShellKind) -> String {
    if command.trim().is_empty() {
        return String::new();
    }
    format!("{command}{}", submit_key(shell))
}

/// 提交一行输入的按键：ConPTY 下 PowerShell / CMD 的 Enter 是 CR；多写一个 LF
/// 会被 PSReadLine 当作「插入新行」，命令执行完就停在续行提示 `>>`。
fn submit_key(shell: TerminalShellKind) -> &'static str {
    match shell {
        TerminalShellKind::PowerShell | TerminalShellKind::Cmd if cfg!(target_os = "windows") => {
            "\r"
        }
        _ => "\n",
    }
}

/// agent 写入常驻会话的文本：把 LF / CRLF 换成该 shell 的提交键，逐行等同于按 Enter。
pub(super) fn normalize_agent_input(input: &str, shell: TerminalShellKind) -> String {
    let key = submit_key(shell);
    if key == "\n" {
        return input.to_string();
    }
    input.replace("\r\n", "\n").replace('\n', key)
}

#[cfg(test)]
#[path = "bootstrap_tests.rs"]
mod tests;
// mac 分支专属测试（M7 / UTF-8 locale）。
#[cfg(all(test, unix))]
#[path = "bootstrap_unix_tests.rs"]
mod unix_tests;
