//! 侧栏分组（Q-257 4a）：`/folders` 命令，`/threads` 按分组分段。
//!
//! 业务都在宿主（`folders_core`，与图形版侧栏、手机随行同一份 user.db）：这里只拆参数、调桥方法
//! `folders.*` / `conversation.move`、出提示。命令只在宿主明确列出能力 `folders.manage` 时出现；
//! 看不到时仍认得，只提示升级（[`command_visible`]）。序号指上次 `/folders` 列出的分组
//! （[`model`] 记着）；分组在别处改过时先核对再动（`app.rs`）。

mod app;
pub(crate) mod model;
pub(crate) mod sections;

pub use model::on_changed;

use std::sync::atomic::{AtomicBool, Ordering};

use crate::app::App;
use crate::commands::{Command, Group};
use crate::protocol::folders::capabilities;
use crate::protocol::host_info::HostInfo;
use crate::threads_manage::{split_target, Pick};

pub const COMMAND: &str = "folders";

/// 命令表里的一行（登记在 [`GROUP`]）；args / desc 存语言键。
pub const FOLDERS: Command = Command {
    name: COMMAND,
    aliases: &[],
    args: "tui:folders.command.args",
    desc: "tui:folders.command.desc",
};

/// 跟着界面语言变的别名。
pub const ALIAS_KEY: &str = "tui:folders.command.alias";

/// 命令表里的这一组（[`crate::commands::GROUPS`] 引用）。
pub const GROUP: Group = Group {
    commands: &[FOLDERS],
    aliases: &[(COMMAND, ALIAS_KEY)],
    visible: command_visible,
    run: App::folders_command,
};

/// 子命令（不随界面语言变，和命令名一样是固定的英文词）。
const SUB_NEW: &str = "new";
const SUB_RENAME: &str = "rename";
const SUB_PIN: &str = "pin";
const SUB_UNPIN: &str = "unpin";
const SUB_DELETE: &str = "delete";
const SUB_MOVE: &str = "move";
/// 参数以它开头就是项目名（与 `/threads` 列表里的写法一致）。
const PROJECT_PREFIX: char = '@';
/// `/folders move … 0`：移出分组、回到项目根层。
pub(crate) const ROOT_INDEX: usize = 0;

/// 用法提示的语言键。
pub(crate) mod usage_keys {
    pub const USAGE: &str = "tui:folders.usage";
    pub const CREATE: &str = "tui:folders.create.prompt";
    pub const RENAME: &str = "tui:folders.rename.prompt";
    pub const MOVE: &str = "tui:folders.move.prompt";
}

/// 命令表没有 App 可问：连上（重连）时把宿主有没有这项能力记在这里。
static AVAILABLE: AtomicBool = AtomicBool::new(false);

/// 记下宿主报的能力（`apply_hello` 调）。
pub fn publish_available(host: &HostInfo) {
    AVAILABLE.store(host.lists(capabilities::MANAGE), Ordering::Relaxed);
}

/// 宿主有没有分组方法（`/threads` 分段也看它）。
pub fn available() -> bool {
    AVAILABLE.load(Ordering::Relaxed)
}

/// 这条命令现在列不列；不是 `/folders` 时 `None`。
pub fn command_visible(name: &str) -> Option<bool> {
    (name == COMMAND).then(available)
}

/// 拆好的子命令。序号都是用户看到的（分组从 1 数，`move` 的 0 是项目根层）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sub<'a> {
    /// 列出分组：给了项目名就列那个项目，否则当前对话所在的项目。
    List(Option<&'a str>),
    New {
        project: Option<&'a str>,
        name: &'a str,
    },
    Rename {
        index: usize,
        name: &'a str,
    },
    Pin {
        index: usize,
        pinned: bool,
    },
    Delete(usize),
    Move {
        thread: Pick<'a>,
        folder: usize,
    },
    /// 参数不对：提示这个语言键。
    Usage(&'static str),
}

fn split_word(args: &str) -> (&str, &str) {
    args.split_once(char::is_whitespace)
        .map_or((args, ""), |(first, rest)| (first, rest.trim()))
}

fn project_of(word: &str) -> Option<&str> {
    word.strip_prefix(PROJECT_PREFIX)
        .filter(|name| !name.is_empty())
}

/// 从 1 数的分组序号。
fn folder_index(word: &str) -> Option<usize> {
    word.parse::<usize>().ok().filter(|n| *n > ROOT_INDEX)
}

/// 拆 `/folders` 的参数；`listed` 是上次 `/threads` 列出的条数（`move` 指对话用）。
pub fn parse(args: &str, listed: usize) -> Sub<'_> {
    let (word, rest) = split_word(args.trim());
    match word {
        "" => Sub::List(None),
        SUB_NEW => new_args(rest),
        SUB_RENAME => match split_word(rest) {
            (index, name) if !name.is_empty() => {
                folder_index(index).map_or(Sub::Usage(usage_keys::RENAME), |index| Sub::Rename {
                    index,
                    name,
                })
            }
            _ => Sub::Usage(usage_keys::RENAME),
        },
        SUB_PIN | SUB_UNPIN => match (folder_index(rest), word == SUB_PIN) {
            (Some(index), pinned) => Sub::Pin { index, pinned },
            (None, _) => Sub::Usage(usage_keys::USAGE),
        },
        SUB_DELETE => folder_index(rest).map_or(Sub::Usage(usage_keys::USAGE), Sub::Delete),
        SUB_MOVE => move_args(rest, listed),
        _ => match (project_of(word), rest) {
            (Some(project), "") => Sub::List(Some(project)),
            _ => Sub::Usage(usage_keys::USAGE),
        },
    }
}

/// `new [@项目] <名称>`：名称可以带空格。
fn new_args(rest: &str) -> Sub<'_> {
    let (first, tail) = split_word(rest);
    let (project, name) = match project_of(first) {
        Some(project) => (Some(project), tail),
        None => (None, rest),
    };
    if name.is_empty() {
        return Sub::Usage(usage_keys::CREATE);
    }
    Sub::New { project, name }
}

/// `move [序号|id] <分组序号|0>`：只有一个词时它是分组，对话是当前这条。
fn move_args(rest: &str, listed: usize) -> Sub<'_> {
    let (thread, folder) = match split_word(rest) {
        (_, "") => (Pick::Current, rest),
        _ => split_target(rest, listed),
    };
    match folder.parse::<usize>() {
        Ok(folder) => Sub::Move { thread, folder },
        Err(_) => Sub::Usage(usage_keys::MOVE),
    }
}

#[cfg(test)]
#[path = "folders_tests.rs"]
mod tests;
