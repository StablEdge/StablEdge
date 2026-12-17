//! `/connect`：连接中心（总览、渠道、新建账号向导）和插件管理的入口。
//!
//! - `/connect` 打开总览，`/connect channels` 直接到渠道页；
//! - `/connect plugins` 打开插件管理，`/connect install <路径>` 预览并安装本机包。
//!
//! 命令始终列出；宿主没列出对应能力时各入口自己提示，不开面板。任务同步不在这里（见 `/sync`）。

use super::{Command, Group};
use crate::app::App;
use crate::connect::center::Tab;
use crate::connect::{ARG_CHANNELS, ARG_INSTALL, ARG_PLUGINS, COMMAND};
use crate::i18n::t;

const USAGE: &str = "tui:connect.usage";

/// 命令表里的这一组（[`super::GROUPS`] 引用）：总是列。
pub(super) const GROUP: Group = Group {
    commands: &[Command {
        name: COMMAND,
        aliases: &[],
        args: "tui:connect.command.args",
        desc: "tui:connect.command.desc",
    }],
    aliases: &[],
    visible: |_| None,
    run: |app, _, args| app.connect_command(args),
};

impl App {
    pub(super) fn connect_command(&mut self, args: &str) {
        let (sub, rest) = args
            .split_once(char::is_whitespace)
            .map_or((args, ""), |(sub, rest)| (sub, rest.trim()));
        match sub {
            "" => self.connect_center_open(Tab::Overview),
            ARG_CHANNELS if rest.is_empty() => self.connect_center_open(Tab::Channels),
            ARG_PLUGINS if rest.is_empty() => self.plugin_manage_open(),
            ARG_INSTALL => self.plugin_install_open(rest),
            _ => self.flash(t(USAGE)),
        }
    }
}
