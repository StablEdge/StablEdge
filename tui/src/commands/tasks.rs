//! `/tasks` 任务中心命令：命令名、本地化别名的语言键；面板在 [`crate::sync_panels`]。
//!
//! 命令总是列出：宿主没报 `task.run.headless` 时打开只提示不可用（`App::tasks_open`）。

use super::{Command, Group};

/// 任务中心。
pub const TASKS: &str = "tasks";
/// 当前语言下的别名（如中文界面的 `/任务`）。
pub const TASKS_ALIAS_KEY: &str = "tui:tasks.command.alias";

/// 命令表里的这一组（[`super::GROUPS`] 引用）。
#[rustfmt::skip]
pub(super) const GROUP: Group = Group {
    commands: &[
        Command { name: TASKS, aliases: &[], args: "", desc: "tui:tasks.command.desc" },
    ],
    aliases: &[(TASKS, TASKS_ALIAS_KEY)],
    visible: super::always_listed,
    run: |app, _, _| app.tasks_open(),
};
