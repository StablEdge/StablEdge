//! `/mobile` 在命令表里的这一组（[`crate::commands::GROUPS`] 引用）。

use super::{available, ALIAS_KEY, COMMAND};
use crate::commands::{Command, Group};

/// 只在宿主能力位 `mobile.available` 或 `mobile.beta_settable` 开着时出现；中文别名 `/手机` 在语言包里。
pub const GROUP: Group = Group {
    commands: &[Command {
        name: COMMAND,
        aliases: &[],
        args: "",
        desc: "tui:mobile.command.desc",
    }],
    aliases: &[(COMMAND, ALIAS_KEY)],
    visible: command_visible,
    run: |app, _, _| app.mobile_command(),
};

fn command_visible(name: &str) -> Option<bool> {
    visible_with(name, available())
}

/// 命令表里这一项现在显不显示：手机命令只在能力位开着时出现；别的命令不归这里管（`None`）。
pub(super) fn visible_with(name: &str, available: bool) -> Option<bool> {
    (name == COMMAND).then_some(available)
}
