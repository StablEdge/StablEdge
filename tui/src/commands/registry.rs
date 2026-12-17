//! 命令登记：命令行、命令组、各模块的组汇总成的总表（从 `commands.rs` 拆出）。加命令：在自己的
//! 模块里写一个 [`Group`] 常量，再在 [`GROUPS`] 末尾加一行；`/help`、「/」浮层、F1 帮助、分派、
//! 别名都从这里来，不用再改别处。

use crate::app::App;

/// 一条命令。args / desc 存语言键（多语言约定 §2），渲染时走 [`super::desc_text`]。
#[derive(Clone, Copy)]
pub struct Command {
    pub name: &'static str,
    pub aliases: &'static [&'static str],
    pub args: &'static str,
    pub desc: &'static str,
}

/// 一个模块登记的一组命令：命令行、当前语言的别名、跟宿主能力位走的显示与否、怎么跑。
pub struct Group {
    pub commands: &'static [Command],
    /// 命令名 → 当前语言别名的语言键（如中文界面的 `/专注`）。
    pub aliases: &'static [(&'static str, &'static str)],
    /// 本组某条命令现在列不列（跟宿主能力位走）；不归本组管、或总是列时 `None`。
    pub visible: fn(&str) -> Option<bool>,
    /// 跑本组的一条命令：规范命令名（不是别名）和参数。
    pub run: fn(&mut App, &str, &str),
}

/// 命令组，按 `/help`、「/」浮层里的显示顺序排；新模块的组加在末尾。
pub const GROUPS: &[Group] = &[
    super::CHAT,
    crate::mobile::GROUP,
    super::TURN,
    crate::oauth::GROUP,
    super::NAV,
    crate::account_cmds::GROUP,
    super::SETTINGS,
    crate::manage::GROUP,
    crate::threads_manage::GROUP,
    super::connect::GROUP,
    super::sync_panels::GROUP,
    crate::doc::GROUP,
    crate::git_panel::GROUP,
    super::issues_panels::GROUP,
    #[cfg(not(feature = "me"))] // 同事消息、通知中心：只有团队版有。
    crate::inbox::GROUP,
    #[cfg(not(feature = "me"))]
    crate::notices::GROUP,
    crate::projects::GROUP,
    #[cfg(not(feature = "me"))] // 办公室与团队、账号服务：只有团队版有。
    crate::team::GROUP,
    super::tasks::GROUP,
    #[cfg(not(feature = "me"))]
    crate::account_services::GROUP,
    crate::account_data::GROUP,
    crate::memory_panel::GROUP,
    crate::storage::GROUP,
    crate::folders::GROUP,
    crate::forge::GROUP,
    #[cfg(feature = "me")] // 模型配置：只有 StablEdge Me 有（W4b）。
    crate::me_models::GROUP,
];

/// 摊平后的命令表（单一来源）：`/help`、「/」浮层、F1 帮助按这个顺序列。
pub const COMMANDS: &[Command] = &TABLE;
const TABLE: [Command; command_count(GROUPS)] = flatten(GROUPS);

const fn command_count(groups: &[Group]) -> usize {
    let (mut n, mut g) = (0, 0);
    while g < groups.len() {
        n += groups[g].commands.len();
        g += 1;
    }
    n
}

const fn flatten<const N: usize>(groups: &[Group]) -> [Command; N] {
    const EMPTY: Command = Command {
        name: "",
        aliases: &[],
        args: "",
        desc: "",
    };
    let mut out = [EMPTY; N];
    let (mut k, mut g) = (0, 0);
    while g < groups.len() {
        let commands = groups[g].commands;
        let mut i = 0;
        while i < commands.len() {
            out[k] = commands[i];
            k += 1;
            i += 1;
        }
        g += 1;
    }
    out
}
