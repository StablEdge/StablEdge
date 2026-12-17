//! 命令表的查找与显示：说明文字取语言、按能力位过滤、按名字 / 别名找命令（从 `commands.rs` 拆出）。

use super::{localized_alias, Command, COMMANDS, GROUPS};

/// 命令 / 快捷键说明：存的是语言键就按当前语言取，其余照旧（tui-i18n 合入后全部存键）。
pub fn desc_text(desc: &str) -> String {
    if crate::i18n::is_key(desc) {
        crate::i18n::t(desc)
    } else {
        desc.to_owned()
    }
}

/// 这条命令现在列不列、认不认：问各命令组（[`super::Group::visible`]，手机、授权、账号、对话管理、
/// 能力管理、同步 / 定时 / 密钥分组命令跟宿主能力位走），都不管就总是列。
pub fn visible(c: &Command) -> bool {
    GROUPS
        .iter()
        .find_map(|g| (g.visible)(c.name))
        .unwrap_or(true)
}

fn named(c: &Command, name: &str) -> bool {
    c.name == name
        || c.aliases.contains(&name)
        || localized_alias(c.name).is_some_and(|alias| alias == name)
}

/// 按命令名、固定别名或当前语言的别名找命令（看不见的命令不认；对话管理命令看不见也认，
/// 由它自己提示升级）。
pub fn find(name: &str) -> Option<&'static Command> {
    COMMANDS
        .iter()
        .filter(|c| visible(c) || crate::threads_manage::is_command(c.name))
        .find(|c| named(c, name))
}

/// 同 [`find`]，但不看能力位：登录页拦命令字用（没登录时手机命令是隐藏的，也要认出来）。
pub fn known(name: &str) -> Option<&'static Command> {
    COMMANDS.iter().find(|c| named(c, name))
}
