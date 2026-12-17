//! 账号类斜杠命令（plan-c-t1b）：`/forge-token`（个人令牌连代码托管账号，实现在
//! `oauth/forge_token.rs`）和 `/lang`（改界面语言，对齐稿 §6）。
//!
//! 命令表没有 App 可问：连上（重连）时把宿主列没列这两项能力记在这里，[`command_visible`]
//! 经命令组 [`GROUP`] 由 `commands/lookup.rs` 问。

use std::sync::atomic::{AtomicBool, Ordering};

use ratatui::text::Line;
use serde_json::json;

use crate::app::App;
use crate::commands::{Command, Group};
use crate::protocol::account::{fields, methods};
use crate::protocol::host_info::{HostInfo, FORGE_TOKEN, UI_LOCALE_SET};
use crate::protocol::UI_LOCALE_FIELD;
use crate::transcript::Block;

/// `/forge-token <平台> [主机]`：只在宿主报了 `forge.token` 时列出。
pub const FORGE_TOKEN_COMMAND: &str = "forge-token";
/// `/lang [语言]`：只在宿主报了 `ui_locale.set` 时列出。
pub const LANG_COMMAND: &str = "lang";
/// `ui_locale.set` 的参数名。
const LOCALE_PARAM: &str = "locale";
/// 语言列表每行前面的缩进。
const INDENT: &str = "  ";

static FORGE_TOKEN_AVAILABLE: AtomicBool = AtomicBool::new(false);
static LANG_AVAILABLE: AtomicBool = AtomicBool::new(false);

pub fn publish_available(host: &HostInfo) {
    FORGE_TOKEN_AVAILABLE.store(host.has(FORGE_TOKEN), Ordering::Relaxed);
    LANG_AVAILABLE.store(host.has(UI_LOCALE_SET), Ordering::Relaxed);
}

/// 这条命令现在列不列；不是这里的命令时 `None`。
pub fn command_visible(name: &str) -> Option<bool> {
    let flag = match name {
        FORGE_TOKEN_COMMAND => &FORGE_TOKEN_AVAILABLE,
        LANG_COMMAND => &LANG_AVAILABLE,
        _ => return None,
    };
    Some(flag.load(Ordering::Relaxed))
}

/// 命令表里的这一组（[`crate::commands::GROUPS`] 引用）。
#[rustfmt::skip]
pub const GROUP: Group = Group {
    commands: &[
        Command { name: FORGE_TOKEN_COMMAND, aliases: &[], args: "tui:forgeToken.command.args", desc: "tui:forgeToken.command.desc" },
        Command { name: LANG_COMMAND, aliases: &[], args: "tui:lang.command.args", desc: "tui:lang.command.desc" },
    ],
    aliases: &[],
    visible: command_visible,
    run: |app, name, args| match name {
        FORGE_TOKEN_COMMAND => app.forge_token(args),
        LANG_COMMAND => app.lang_command(args),
        _ => {}
    },
};

/// `/lang` 的参数 → 发给宿主的取值：`system`（或当前语言里「跟随系统」的说法）、
/// 支持的语言标签（不分大小写，也认 `en` 这类前缀，规则同 `i18n::normalize`）；认不出 `None`。
pub fn parse_locale(arg: &str) -> Option<&'static str> {
    let arg = arg.trim();
    if arg.eq_ignore_ascii_case(fields::LOCALE_SYSTEM) || arg == t!("tui:lang.system") {
        return Some(fields::LOCALE_SYSTEM);
    }
    crate::i18n::normalize(arg)
}

/// 语言列表：当前那一项打勾，最后一行是「跟随系统」。
pub fn locale_lines(check: &str) -> Vec<Line<'static>> {
    let current = crate::i18n::current_locale();
    let blank = " ".repeat(crate::text::width(check));
    let mut lines = vec![Line::from(t!("tui:lang.current", locale = current))];
    for tag in crate::i18n::supported_locales() {
        let mark = if *tag == current {
            check
        } else {
            blank.as_str()
        };
        lines.push(Line::from(format!("{INDENT}{mark} {tag}")));
    }
    let system = t!("tui:lang.system");
    lines.push(Line::from(format!(
        "{INDENT}{blank} {} ({system})",
        fields::LOCALE_SYSTEM
    )));
    lines.push(Line::from(t!("tui:lang.usage")));
    lines
}

impl App {
    /// `/lang [语言]`：不带参数列出可选语言；带了就让宿主写偏好、换语言（宿主随后还会推
    /// `ui_locale_changed`，这里先按应答换上，提示用新语言说）。
    pub(crate) fn lang_command(&mut self, args: &str) {
        if !self.host.has(UI_LOCALE_SET) {
            return self.flash(t!("tui:bridge.localeSetUnsupported"));
        }
        if args.is_empty() {
            let lines = locale_lines(self.theme.glyphs().ok);
            self.transcript.push(Block::Lines(lines));
            return;
        }
        let Some(locale) = parse_locale(args) else {
            return self.flash(t!("tui:lang.unknown", locale = args));
        };
        match self.call(methods::UI_LOCALE_SET, json!({ LOCALE_PARAM: locale })) {
            Ok(reply) => {
                crate::handshake::apply_ui_locale(&reply);
                let applied = reply
                    .get(UI_LOCALE_FIELD)
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(locale);
                let shown = if locale == fields::LOCALE_SYSTEM {
                    format!("{} ({applied})", t!("tui:lang.system"))
                } else {
                    applied.to_owned()
                };
                self.notice(t!("tui:lang.changed", locale = shown));
            }
            Err(error) => self.fail(&error),
        }
    }
}

#[cfg(test)]
#[path = "account_cmds_tests.rs"]
mod tests;
