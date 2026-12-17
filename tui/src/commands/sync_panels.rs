//! `/sync`、`/schedule`、`/secret-groups` 三条命令（方案 C t1e）：命令名、本地化别名的语言键、
//! 跟宿主能力位走的显示与否；打开面板在 [`crate::sync_panels`]。

use super::{Command, Group};
use crate::app::App;

/// 任务同步、接单设置、外部来源。
pub const SYNC: &str = "sync";
/// 对话定时。
pub const SCHEDULE: &str = "schedule";
/// 密钥分组。
pub const SECRET_GROUPS: &str = "secret-groups";
/// 三条命令在当前语言下的别名（如中文界面的 `/同步`）。
pub const SYNC_ALIAS_KEY: &str = "tui:sync.command.alias";
pub const SCHEDULE_ALIAS_KEY: &str = "tui:schedule.command.alias";
pub const SECRET_GROUPS_ALIAS_KEY: &str = "tui:secret.group.command.alias";

/// 这三条命令现在列不列（宿主报了对应能力才列）；不是这三条时 `None`。
pub fn command_visible(name: &str) -> Option<bool> {
    match name {
        SYNC => Some(crate::sync_panels::sync_available()),
        SCHEDULE => Some(crate::sync_panels::schedule_available()),
        SECRET_GROUPS => Some(crate::sync_panels::secret_groups_available()),
        _ => None,
    }
}

/// 命令表里的这一组（[`super::GROUPS`] 引用）。
#[rustfmt::skip]
pub(super) const GROUP: Group = Group {
    commands: &[
        Command { name: SYNC, aliases: &[], args: "", desc: "tui:sync.command.desc" },
        Command { name: SCHEDULE, aliases: &[], args: "", desc: "tui:schedule.command.desc" },
        Command { name: SECRET_GROUPS, aliases: &[], args: "", desc: "tui:secret.group.command.desc" },
    ],
    aliases: &[
        (SYNC, SYNC_ALIAS_KEY),
        (SCHEDULE, SCHEDULE_ALIAS_KEY),
        (SECRET_GROUPS, SECRET_GROUPS_ALIAS_KEY),
    ],
    visible: command_visible,
    run: |app, name, _| app.sync_panels_command(name),
};

impl App {
    /// 打开对应的面板（命令表已按能力位过滤；宿主中途变了由面板自己提示不可用）。
    pub fn sync_panels_command(&mut self, name: &str) {
        match name {
            SYNC => self.sync_open(),
            SCHEDULE => self.schedule_open(),
            SECRET_GROUPS => self.secret_groups_open(),
            _ => {}
        }
    }
}
