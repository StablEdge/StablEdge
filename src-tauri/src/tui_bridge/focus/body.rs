//! 自动轮次的正文与目标名字，照图形版拼：
//! - 画面一段：`chat:focus.auto.changed`（「画面有变化：A、B」，`focusAutoTurn.ts`）；
//! - 终端每个一段：`chat:focus.auto.terminal` 标题，下面是最近 60 行的围栏代码块
//!   （`focusTerminalTurn.ts`，内容是宿主已脱敏的终端片段）；
//! - 各段之间空一行。
//!
//! 文案按宿主当前界面语言渲染（`tui_bridge::text::render`），与图形版同一批键。

use super::keys;
use crate::terminal::{TerminalKind, TerminalOwner, TerminalSessionInfo, TerminalShellKind};
use crate::tui_bridge::text::render;

/// 段与段之间。
const SECTION_SEPARATOR: &str = "\n\n";
/// 终端输出本身含 ``` 时换一种围栏，免得把代码块提前截断（同 `focusTerminalTurn.ts::fenced`）。
const FENCE: &str = "```";
const FENCE_ALT: &str = "~~~~";
const FENCE_LANG: &str = "text";

/// 终端最近一次命中了什么（来自 `focus_terminal_trigger`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Trigger {
    Keyword(String),
    ExitCode { code: Option<i32>, collapsed: bool },
}

pub(super) fn fenced(text: &str) -> String {
    let fence = if text.contains(FENCE) {
        FENCE_ALT
    } else {
        FENCE
    };
    format!("{fence}{FENCE_LANG}\n{text}\n{fence}")
}

/// 「命中关键词 error」「命令退出码 1」（`focusTerminals.ts::triggerSummary`）。
pub(super) fn trigger_summary(trigger: &Trigger) -> String {
    match trigger {
        Trigger::Keyword(keyword) => render(keys::HIT_KEYWORD, &[("keyword", keyword)]),
        Trigger::ExitCode { code, collapsed } => {
            let code = code.map_or_else(|| "?".to_owned(), |c| c.to_string());
            let key = if *collapsed {
                keys::HIT_EXIT_CODE_COLLAPSED
            } else {
                keys::HIT_EXIT_CODE
            };
            render(key, &[("code", &code)])
        }
    }
}

/// 画面那一段；没有画面变化时为 `None`。
pub(super) fn changed_section(labels: &[String]) -> Option<String> {
    if labels.is_empty() {
        return None;
    }
    // 图形版写死了中文顿号（`join("、")`）；这里按语言取分隔符。
    let targets = labels.join(&render(keys::TARGET_SEPARATOR, &[]));
    Some(render(keys::AUTO_CHANGED, &[("targets", &targets)]))
}

/// 一个终端那一段：标题 + 片段（取不到输出时只留标题）。
pub(super) fn terminal_section(name: &str, trigger: Option<&Trigger>, excerpt: &str) -> String {
    let reason = trigger.map(trigger_summary).unwrap_or_default();
    let head = render(keys::AUTO_TERMINAL, &[("name", name), ("reason", &reason)]);
    let excerpt = excerpt.trim();
    if excerpt.is_empty() {
        head
    } else {
        format!("{head}\n{}", fenced(excerpt))
    }
}

pub(super) fn compose(sections: Vec<String>) -> String {
    sections.join(SECTION_SEPARATOR)
}

/// 终端的 shell 名（同前端 `terminalShellLabel`，都是产品名，不翻译）。
fn shell_label(info: &TerminalSessionInfo) -> &'static str {
    if matches!(info.owner, TerminalOwner::Agent) {
        return "Agent Shell";
    }
    if matches!(info.kind, TerminalKind::Ssh) {
        return "SSH";
    }
    match info.shell {
        TerminalShellKind::Cmd => "CMD",
        TerminalShellKind::Bash => "Bash",
        TerminalShellKind::PowerShell => "PowerShell",
    }
}

/// cwd 的末级目录名（同前端 `folderNameFromCwd`）。
fn folder_name(cwd: &str) -> &str {
    let trimmed = cwd.trim().trim_end_matches(['/', '\\']);
    trimmed.rsplit(['/', '\\']).next().unwrap_or(trimmed)
}

/// 终端的名字：标签页标题 `{Shell} {folder}`，SSH 的加上标记（同前端 `terminalLabel`）。
pub(super) fn terminal_label(info: &TerminalSessionInfo) -> String {
    let shell = shell_label(info);
    let folder = folder_name(&info.cwd);
    let tab = if folder.is_empty() {
        shell.to_owned()
    } else {
        format!("{shell} {folder}")
    };
    if matches!(info.kind, TerminalKind::Ssh) {
        render(keys::SSH_LABEL, &[("name", &tab)])
    } else {
        tab
    }
}

/// 显示器的默认名字（客户端没给 label 时）：「显示器 N」，N 从 1 数。
pub(super) fn display_label(index: u32) -> String {
    render(keys::DISPLAY_NAME, &[("index", &(index + 1).to_string())])
}

/// 窗口的默认名字：「应用名 · 窗口标题」，应用名去掉 `.exe`（同前端 `processLabel`）。
pub(super) fn window_label(process_name: &str, title: &str) -> String {
    let app = process_name
        .strip_suffix(".exe")
        .or_else(|| process_name.strip_suffix(".EXE"))
        .unwrap_or(process_name);
    format!("{app} \u{b7} {title}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::terminal::TerminalStatus;

    fn info(
        owner: TerminalOwner,
        kind: TerminalKind,
        shell: TerminalShellKind,
    ) -> TerminalSessionInfo {
        TerminalSessionInfo {
            shell_id: "s1".into(),
            owner,
            thread_id: None,
            kind,
            shell,
            status: TerminalStatus::Running,
            command: String::new(),
            cwd: r"D:\proj\api\".into(),
            created_at_ms: 0,
            exit_code: None,
            process_id: None,
            log_path: String::new(),
        }
    }

    #[test]
    fn fences_switch_when_the_output_has_backticks() {
        assert_eq!(fenced("a"), "```text\na\n```");
        assert_eq!(fenced("x ``` y"), "~~~~text\nx ``` y\n~~~~");
    }

    #[test]
    fn terminal_labels_follow_the_tab_title() {
        let local = info(
            TerminalOwner::User,
            TerminalKind::Local,
            TerminalShellKind::PowerShell,
        );
        assert_eq!(terminal_label(&local), "PowerShell api");
        let agent = info(
            TerminalOwner::Agent,
            TerminalKind::Local,
            TerminalShellKind::Cmd,
        );
        assert_eq!(terminal_label(&agent), "Agent Shell api");
        let mut bare = info(
            TerminalOwner::User,
            TerminalKind::Local,
            TerminalShellKind::Bash,
        );
        bare.cwd = String::new();
        assert_eq!(terminal_label(&bare), "Bash");
        assert_eq!(folder_name("/home/me/"), "me");
    }

    #[test]
    fn window_labels_drop_the_exe_suffix() {
        assert_eq!(window_label("Feishu.exe", "客服群"), "Feishu · 客服群");
        assert_eq!(window_label("code", "main.rs"), "code · main.rs");
    }

    #[test]
    fn sections_are_joined_by_a_blank_line_and_empty_parts_are_skipped() {
        assert_eq!(changed_section(&[]), None);
        assert_eq!(compose(vec!["a".into(), "b".into()]), "a\n\nb");
    }
}
