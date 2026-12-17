//! `/issues`、`/questions`、`/allowlist` 三条命令（支 7b）：命令名、本地化别名的语言键、跟宿主
//! 能力位走的显示与否；打开面板在 [`crate::issues_panel`]。

use super::{Command, Group};
use crate::app::App;

/// 待办。
pub const ISSUES: &str = "issues";
/// 等你回答的问题。
pub const QUESTIONS: &str = "questions";
/// 派发白名单（只有团队版有）。
#[cfg(not(feature = "me"))]
pub const ALLOWLIST: &str = "allowlist";
/// 三条命令在当前语言下的别名（如中文界面的 `/待办`）。
pub const ISSUES_ALIAS_KEY: &str = "tui:issues.command.alias";
pub const QUESTIONS_ALIAS_KEY: &str = "tui:questions.command.alias";
#[cfg(not(feature = "me"))]
pub const ALLOWLIST_ALIAS_KEY: &str = "tui:allowlist.command.alias";

/// 这三条命令现在列不列（宿主报了对应能力才列）；不是这三条时 `None`。
pub fn command_visible(name: &str) -> Option<bool> {
    match name {
        ISSUES => Some(crate::issues_panel::issues_available()),
        QUESTIONS => Some(crate::issues_panel::questions_available()),
        #[cfg(not(feature = "me"))]
        ALLOWLIST => Some(crate::issues_panel::allowlist_available()),
        _ => None,
    }
}

/// 命令表里的这一组（[`super::GROUPS`] 引用）。
#[rustfmt::skip]
pub(super) const GROUP: Group = Group {
    commands: &[
        Command { name: ISSUES, aliases: &[], args: "", desc: "tui:issues.command.desc" },
        Command { name: QUESTIONS, aliases: &[], args: "", desc: "tui:questions.command.desc" },
        #[cfg(not(feature = "me"))] // 派发白名单只有团队版有。
        Command { name: ALLOWLIST, aliases: &[], args: "", desc: "tui:allowlist.command.desc" },
    ],
    aliases: &[
        (ISSUES, ISSUES_ALIAS_KEY),
        (QUESTIONS, QUESTIONS_ALIAS_KEY),
        #[cfg(not(feature = "me"))]
        (ALLOWLIST, ALLOWLIST_ALIAS_KEY),
    ],
    visible: command_visible,
    run: |app, name, _| app.issues_panels_command(name),
};

impl App {
    /// 打开对应的面板（命令表已按能力位过滤；宿主中途变了由面板自己提示不可用）。
    pub fn issues_panels_command(&mut self, name: &str) {
        match name {
            ISSUES => self.issues_open(),
            QUESTIONS => self.questions_open(),
            #[cfg(not(feature = "me"))]
            ALLOWLIST => self.allowlist_open(),
            _ => {}
        }
    }
}
