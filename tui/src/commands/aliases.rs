//! 跟着界面语言变的命令别名，如中文界面下的 `/专注`（命令名本身不变，别名从语言包取）。
//!
//! 命令名 → 别名语言键的对照由各命令组自己登记（[`super::Group::aliases`]）。

use super::GROUPS;

/// 命令 `name` 在当前语言下的别名（没有、为空或与命令名相同就 `None`）。
pub fn localized_alias(name: &str) -> Option<String> {
    GROUPS
        .iter()
        .flat_map(|g| g.aliases)
        .find(|(n, _)| *n == name)
        .map(|(_, key)| crate::i18n::t(key))
        .filter(|alias| !alias.is_empty() && alias != name)
}
