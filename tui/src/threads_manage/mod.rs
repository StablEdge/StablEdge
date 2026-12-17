//! 对话管理（方案 C N2）：`/rename`、`/delete`、`/export`、`/fork`。
//!
//! 业务都在宿主：改名、删除、分叉走图形版同一份主体，导出是图形版 Markdown 导出器的移植。这里只管命令、
//! 确认卡和提示。删除、分叉分两步：先不带 `confirm` 调一次，宿主回确认码和对话概要，弹 [`ManageCard`]；
//! 用户确认后再带 `confirm: true` 调。四条命令只在宿主明确列出对应能力时出现；看不到时仍认得命令，
//! 只提示升级（[`command_visible`]、`commands::lookup::find`）。

mod app;
mod card;
mod fork;
pub use card::{CardKind, ManageCard};

use std::sync::atomic::{AtomicBool, Ordering};

use crate::app::App;
use crate::commands::{Command, Group};
use crate::protocol::host_info::HostInfo;
use crate::protocol::threads_manage::capabilities;

pub const RENAME_COMMAND: &str = "rename";
pub const DELETE_COMMAND: &str = "delete";
pub const EXPORT_COMMAND: &str = "export";
pub const FORK_COMMAND: &str = "fork";

/// 命令表里的四行（登记在 [`GROUP`]）；args / desc 存语言键。
pub const RENAME: Command = Command {
    name: RENAME_COMMAND,
    aliases: &[],
    args: "tui:threads.command.rename.args",
    desc: "tui:threads.command.rename.desc",
};
pub const DELETE: Command = Command {
    name: DELETE_COMMAND,
    aliases: &[],
    args: "tui:threads.command.delete.args",
    desc: "tui:threads.command.delete.desc",
};
pub const EXPORT: Command = Command {
    name: EXPORT_COMMAND,
    aliases: &[],
    args: "tui:threads.command.export.args",
    desc: "tui:threads.command.export.desc",
};
pub const FORK: Command = Command {
    name: FORK_COMMAND,
    aliases: &[],
    args: "tui:threads.command.fork.args",
    desc: "tui:threads.command.fork.desc",
};

/// 命令表里的这一组（[`crate::commands::GROUPS`] 引用）。
pub const GROUP: Group = Group {
    commands: &[RENAME, DELETE, EXPORT, FORK],
    aliases: &[
        (RENAME_COMMAND, RENAME_ALIAS_KEY),
        (DELETE_COMMAND, DELETE_ALIAS_KEY),
        (EXPORT_COMMAND, EXPORT_ALIAS_KEY),
        (FORK_COMMAND, FORK_ALIAS_KEY),
    ],
    visible: command_visible,
    run: App::manage_thread,
};

/// 跟着界面语言变的别名（登记在 [`GROUP`]）。
pub const RENAME_ALIAS_KEY: &str = "tui:threads.command.rename.alias";
pub const DELETE_ALIAS_KEY: &str = "tui:threads.command.delete.alias";
pub const EXPORT_ALIAS_KEY: &str = "tui:threads.command.export.alias";
pub const FORK_ALIAS_KEY: &str = "tui:threads.command.fork.alias";

/// 对话 id 的前缀：参数以它开头就当 id。
const THREAD_ID_PREFIX: &str = "thread-";

/// 命令表没有 App 可问：连上（重连）时把宿主有没有这四项能力记在这里。
static RENAME_ON: AtomicBool = AtomicBool::new(false);
static DELETE_ON: AtomicBool = AtomicBool::new(false);
static EXPORT_ON: AtomicBool = AtomicBool::new(false);
static FORK_ON: AtomicBool = AtomicBool::new(false);

fn flag(name: &str) -> Option<&'static AtomicBool> {
    match name {
        RENAME_COMMAND => Some(&RENAME_ON),
        DELETE_COMMAND => Some(&DELETE_ON),
        EXPORT_COMMAND => Some(&EXPORT_ON),
        FORK_COMMAND => Some(&FORK_ON),
        _ => None,
    }
}

/// 记下宿主报的能力（`apply_hello` 调）。
pub fn publish_available(host: &HostInfo) {
    for (on, capability) in [
        (&RENAME_ON, capabilities::RENAME),
        (&DELETE_ON, capabilities::DELETE),
        (&EXPORT_ON, capabilities::EXPORT),
        (&FORK_ON, capabilities::FORK),
    ] {
        on.store(host.lists(capability), Ordering::Relaxed);
    }
}

/// 是不是这四条命令之一。
pub fn is_command(name: &str) -> bool {
    flag(name).is_some()
}

/// 这条命令现在列不列；不是对话管理命令时 `None`。
pub fn command_visible(name: &str) -> Option<bool> {
    flag(name).map(|on| on.load(Ordering::Relaxed))
}

/// 参数里指的是哪条对话。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pick<'a> {
    /// 当前打开的对话。
    Current,
    /// 上次 `/threads` 列表的第几条（从 0 数）。
    Listed(usize),
    /// 直接给的对话 id。
    Id(&'a str),
}

/// 拆出第一个词指的对话和其余部分。第一个词是 `thread-` 开头的 id，或在 `1..=listed` 里的序号
/// 才算指对话；否则整段原样留给调用方（指当前对话）。
pub fn split_target(args: &str, listed: usize) -> (Pick<'_>, &str) {
    let (first, rest) = args
        .split_once(char::is_whitespace)
        .map_or((args, ""), |(first, rest)| (first, rest.trim()));
    if first.starts_with(THREAD_ID_PREFIX) {
        return (Pick::Id(first), rest);
    }
    match first.parse::<usize>() {
        Ok(n) if (1..=listed).contains(&n) => (Pick::Listed(n - 1), rest),
        _ => (Pick::Current, args),
    }
}

/// `/rename` 的参数：`[序号|id] <新标题>`。只有一个词时它就是标题（如 `/rename 2025`）。
pub fn rename_args(args: &str, listed: usize) -> (Pick<'_>, &str) {
    match split_target(args, listed) {
        (Pick::Current, _) => (Pick::Current, args),
        (_, "") => (Pick::Current, args),
        picked => picked,
    }
}

#[cfg(test)]
#[path = "threads_manage_tests.rs"]
mod tests;
