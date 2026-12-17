//! Shell Integration 的"命令结束"标记（`ESC ] 633 ; D ; stabledge ; <退出码> BEL`）。
//!
//! PowerShell 与 Bash 的集成脚本在每条命令跑完、回到提示符时输出它（见
//! `shell_integration` 与 `resources/terminal/bash-integration.sh`）。常驻会话的 shell
//! 本身不退出，agent 要"等命令结束"只能认这个标记。
//!
//! 退出码后可再跟一段 `;<来源>`：PowerShell 只有 `$?` 为假、又拿不到原生命令的
//! `$LASTEXITCODE` 时，退出码是折叠出来的 1，标成 [`SOURCE_COLLAPSED`]；Agent 的 cd 失败停下本行
//! 时标成 [`SOURCE_CD_STOPPED`]。没有这一段（Bash、老脚本）按真实退出码处理。

use super::types::{TerminalOwner, TerminalShellKind};

const PREFIX: &[u8] = b"\x1b]633;D;stabledge;";
const TERMINATOR: u8 = 0x07;
const FIELD_SEPARATOR: char = ';';
/// 退出码最多几位（含负号）；更长的视为坏数据。
const CODE_MAX_LEN: usize = 12;
/// 来源段的最大长度（含分隔符）。
const SOURCE_MAX_LEN: usize = 16;
/// PowerShell 集成脚本在退出码是折叠值时写的来源（与 `shell_integration` 脚本一致）。
pub(super) const SOURCE_COLLAPSED: &str = "collapsed";
/// PowerShell 集成脚本在「本行被 Agent 的 cd 失败停下」时写的来源（码为 1）。
pub(super) const SOURCE_CD_STOPPED: &str = "cd_stopped";
/// 一个完整标记的最大长度：新输出可能把标记切成两半，扫描时要往前多看这么多字节。
pub(super) const MARKER_MAX_LEN: usize = PREFIX.len() + CODE_MAX_LEN + SOURCE_MAX_LEN + 1;

/// 一条命令的结束：退出码，以及它是不是 PowerShell 折叠出来的 1、是不是 cd 停下的。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct CommandDone {
    pub code: i32,
    pub collapsed: bool,
    pub cd_stopped: bool,
}

/// 本地会话会不会输出标记：与 `bootstrap::build_shell_command` 同口径——CMD 不注入集成脚本，
/// 用户配了自定义 shell 命令行时也不注入；Agent 自己的 CMD 会话靠命令行后缀输出（见 `cmd_tracking`）。
pub(super) fn emits_command_markers(
    owner: TerminalOwner,
    shell: TerminalShellKind,
    configured_command_line: Option<&str>,
) -> bool {
    if super::cmd_tracking::tracks(owner, shell) {
        return true;
    }
    let configured = configured_command_line.is_some_and(|line| !line.trim().is_empty());
    shell != TerminalShellKind::Cmd && !configured
}

/// 同 `emits_command_markers`，按创建参数判。
pub(super) fn emits_markers_for(params: &super::CreateParams) -> bool {
    emits_command_markers(
        params.owner,
        params.shell,
        params.shell_command_line.as_deref(),
    )
}

/// 窗口里最后一个完整标记：返回它结束处在窗口内的偏移和命令结束信息。
pub(super) fn last_command_done(window: &[u8]) -> Option<(usize, CommandDone)> {
    let mut found = None;
    let mut from = 0;
    while let Some(offset) = find(&window[from..], PREFIX) {
        let start = from + offset + PREFIX.len();
        let tail = &window[start..window.len().min(start + CODE_MAX_LEN + SOURCE_MAX_LEN + 1)];
        if let Some(len) = tail.iter().position(|byte| *byte == TERMINATOR) {
            if let Some(done) = parse_body(&tail[..len]) {
                found = Some((start + len + 1, done));
            }
        }
        from = start;
    }
    found
}

fn parse_body(body: &[u8]) -> Option<CommandDone> {
    let text = std::str::from_utf8(body).ok()?;
    let (code, source) = match text.split_once(FIELD_SEPARATOR) {
        Some((code, source)) => (code, Some(source)),
        None => (text, None),
    };
    if code.len() > CODE_MAX_LEN {
        return None;
    }
    Some(CommandDone {
        code: code.parse().ok()?,
        collapsed: source == Some(SOURCE_COLLAPSED),
        cd_stopped: source == Some(SOURCE_CD_STOPPED),
    })
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_last_complete_marker_and_its_exit_code() {
        let raw = b"out\x1b]633;D;stabledge;0\x07PS> x\r\n\x1b]633;D;stabledge;1\x07PS> ";
        let (end, done) = last_command_done(raw).expect("marker");
        assert_eq!(done.code, 1);
        assert!(!done.collapsed);
        assert_eq!(&raw[end..], b"PS> ");
    }

    #[test]
    fn reads_the_optional_source_field() {
        let real = last_command_done(b"\x1b]633;D;stabledge;3;exact\x07").expect("marker");
        assert_eq!(
            real.1,
            CommandDone {
                code: 3,
                collapsed: false,
                cd_stopped: false
            }
        );
        let collapsed = last_command_done(b"\x1b]633;D;stabledge;1;collapsed\x07").expect("marker");
        assert_eq!(
            collapsed.1,
            CommandDone {
                code: 1,
                collapsed: true,
                cd_stopped: false
            }
        );
        let cd = last_command_done(b"\x1b]633;D;stabledge;1;cd_stopped\x07").expect("marker");
        assert!(cd.1.cd_stopped && !cd.1.collapsed);
        let negative = last_command_done(b"\x1b]633;D;stabledge;-1073741510;exact\x07");
        assert_eq!(negative.expect("marker").1.code, -1_073_741_510);
    }

    #[test]
    fn only_integrated_shells_emit_markers() {
        let user = TerminalOwner::User;
        assert!(emits_command_markers(
            user,
            TerminalShellKind::PowerShell,
            None
        ));
        assert!(emits_command_markers(
            user,
            TerminalShellKind::Bash,
            Some("  ")
        ));
        assert!(!emits_command_markers(user, TerminalShellKind::Cmd, None));
        assert!(!emits_command_markers(
            TerminalOwner::Agent,
            TerminalShellKind::PowerShell,
            Some("pwsh -NoLogo")
        ));
        let agent_cmd = emits_command_markers(TerminalOwner::Agent, TerminalShellKind::Cmd, None);
        assert_eq!(agent_cmd, cfg!(target_os = "windows"));
    }

    #[test]
    fn ignores_half_written_or_malformed_markers() {
        assert!(last_command_done(b"\x1b]633;D;stabledge;0").is_none());
        assert!(last_command_done(b"\x1b]633;D;stabledge;abc\x07").is_none());
        assert!(last_command_done(b"\x1b]633;D;stabledge;;collapsed\x07").is_none());
        assert!(last_command_done(b"\x1b]633;D;stabledge;1234567890123;exact\x07").is_none());
        assert!(last_command_done(b"\x1b]633;E;stabledge;Zg==\x07").is_none());
        assert!(last_command_done(b"plain output").is_none());
    }
}
