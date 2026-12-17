//! `/settings` 后面带子命令时：终端里能改的设置（方案 C 支10b）。
//!
//! - `/settings shell`：看默认终端 shell 与两种 shell 的启动命令（N18）；
//!   `/settings shell <power_shell|cmd>` 改默认类型；`/settings shell <类型> line <命令行>` 改那种 shell 的
//!   启动命令；`/settings shell <类型> reset` 恢复默认命令。规则在宿主（同图形版「系统与插件 › 默认终端」：
//!   去首尾空白、空即默认），改完图形版设置页实时刷新。
//! - `/settings autostart [on|off]`：纯终端宿主开机自启（N22；按 Q-270 用户已定：默认关，这里可以打开）。
//!   和图形版的自启互斥：打开时宿主顺带关掉图形版那一项，这里提示一句。
//!
//! 不认识的子命令交回 `/settings` 照常列清单。

use serde_json::{json, Map, Value};

use crate::app::App;
use crate::i18n::t;
use crate::protocol::shell_autostart::{capabilities, fields, kinds, methods};

/// `/settings` 后面的子命令。
pub(super) const ARG_SHELL: &str = "shell";
/// `shell <类型>` 后面的词。
const WORD_LINE: &str = "line";
const WORD_RESET: &str = "reset";
/// `/settings` 后面的子命令：开机自启。
pub(super) const ARG_AUTOSTART: &str = "autostart";
/// `autostart` 后面的词。
const WORD_ON: &str = "on";
const WORD_OFF: &str = "off";
/// `power_shell` 的常见写法（宿主 `from_pref_str` 也认）。
const POWERSHELL_ALIAS: &str = "powershell";
const INDENT: &str = "  ";
const LIST_SEP: &str = ", ";

/// `/settings shell ...` 解析出来的动作。
#[derive(Debug, PartialEq, Eq)]
pub(super) enum ShellArgs {
    Show,
    Kind(&'static str),
    Line { kind: &'static str, line: String },
    Reset(&'static str),
}

/// 第一个词与其后原样的部分（命令行里的空格要保留）。
fn first_word(text: &str) -> (&str, &str) {
    let text = text.trim();
    match text.split_once(char::is_whitespace) {
        Some((word, rest)) => (word, rest.trim()),
        None => (text, ""),
    }
}

/// 类型名 → 规范值；不认识的为 `None`。
pub(super) fn shell_kind(word: &str) -> Option<&'static str> {
    match word {
        kinds::POWER_SHELL | POWERSHELL_ALIAS => Some(kinds::POWER_SHELL),
        kinds::CMD => Some(kinds::CMD),
        _ => None,
    }
}

/// `shell` 后面的部分；用法不对为 `None`（提示用法）。
pub(super) fn parse_shell(rest: &str) -> Option<ShellArgs> {
    let (word, rest) = first_word(rest);
    if word.is_empty() {
        return Some(ShellArgs::Show);
    }
    let kind = shell_kind(word)?;
    let (action, line) = first_word(rest);
    match action {
        "" => Some(ShellArgs::Kind(kind)),
        WORD_RESET if line.is_empty() => Some(ShellArgs::Reset(kind)),
        WORD_LINE if !line.is_empty() => Some(ShellArgs::Line {
            kind,
            line: line.to_owned(),
        }),
        _ => None,
    }
}

fn command_lines(kind: &str, line: &str) -> Value {
    let mut lines = Map::new();
    lines.insert(kind.to_owned(), Value::from(line));
    json!({ fields::COMMAND_LINES: lines })
}

/// `settings.default_shell.set` 的参数；`Show` 不写，为 `None`。
pub(super) fn shell_params(args: &ShellArgs) -> Option<Value> {
    match args {
        ShellArgs::Show => None,
        ShellArgs::Kind(kind) => Some(json!({ fields::KIND: kind })),
        // 空串 = 恢复默认（宿主写入默认命令行）。
        ShellArgs::Reset(kind) => Some(command_lines(kind, "")),
        ShellArgs::Line { kind, line } => Some(command_lines(kind, line)),
    }
}

/// `settings.default_shell.get/set` 的应答 → 要显示的行（纯函数）。
pub(super) fn shell_lines(reply: &Value) -> Vec<String> {
    let kind = reply[fields::KIND].as_str().unwrap_or_default();
    let mut lines = vec![t!("tui:settings.shell.current", kind = kind)];
    if reply[fields::EDITABLE].as_bool() != Some(true) {
        lines.push(t("tui:settings.shell.readOnly"));
        return lines;
    }
    if let Some(map) = reply[fields::COMMAND_LINES].as_object() {
        for (name, line) in map {
            lines.push(format!(
                "{INDENT}{}",
                t!(
                    "tui:settings.shell.line",
                    kind = name,
                    line = line.as_str().unwrap_or_default()
                )
            ));
        }
    }
    let choices: Vec<&str> = reply[fields::KINDS]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    lines.push(t!(
        "tui:settings.shell.usage",
        kinds = choices.join(LIST_SEP)
    ));
    lines
}

/// `autostart` 后面的部分：只看为 `Some(None)`，开 / 关为 `Some(Some(_))`；用法不对为 `None`。
pub(super) fn parse_autostart(rest: &str) -> Option<Option<bool>> {
    match rest.trim() {
        "" => Some(None),
        WORD_ON => Some(Some(true)),
        WORD_OFF => Some(Some(false)),
        _ => None,
    }
}

/// `settings.autostart.get/set` 的应答 → 要显示的行（纯函数）。
pub(super) fn autostart_lines(reply: &Value) -> Vec<String> {
    if reply[fields::SUPPORTED].as_bool() != Some(true) {
        return vec![t("tui:settings.autostart.unsupported")];
    }
    let mut lines = vec![if reply[fields::ENABLED].as_bool() == Some(true) {
        t("tui:settings.autostart.on")
    } else {
        t("tui:settings.autostart.off")
    }];
    if reply[fields::OTHER_DISABLED].as_bool() == Some(true) {
        lines.push(t("tui:settings.autostart.guiDisabled"));
    } else if reply[fields::OTHER_ENABLED].as_bool() == Some(true) {
        lines.push(t("tui:settings.autostart.guiEnabled"));
    }
    lines.push(t("tui:settings.autostart.usage"));
    lines
}

impl App {
    /// `/settings <子命令>`：认得的子命令处理完返回 `true`；不认识的返回 `false`，交回清单。
    pub(super) fn settings_write_command(&mut self, args: &str) -> bool {
        let (word, rest) = first_word(args);
        match word {
            ARG_SHELL => self.settings_shell_command(rest),
            ARG_AUTOSTART => self.settings_autostart_command(rest),
            _ => return false,
        }
        true
    }

    fn settings_shell_command(&mut self, rest: &str) {
        if !self.host.lists(capabilities::DEFAULT_SHELL) {
            return self.flash(t("tui:threads.needUpgrade"));
        }
        let Some(args) = parse_shell(rest) else {
            return self.flash(t("tui:settings.shell.badArgs"));
        };
        let reply = match shell_params(&args) {
            None => self.call(methods::DEFAULT_SHELL_GET, json!({})),
            Some(params) => self.call(methods::DEFAULT_SHELL_SET, params),
        };
        match reply {
            Ok(reply) => {
                if args != ShellArgs::Show {
                    self.notice(t("tui:settings.shell.saved"));
                }
                for line in shell_lines(&reply) {
                    self.notice(line);
                }
            }
            Err(error) => self.fail(&error),
        }
    }

    fn settings_autostart_command(&mut self, rest: &str) {
        if !self.host.lists(capabilities::AUTOSTART) {
            // 图形版宿主不列：它的自启在图形版设置里改。
            return self.flash(t("tui:settings.autostart.hostOnly"));
        }
        let Some(enabled) = parse_autostart(rest) else {
            return self.flash(t("tui:settings.autostart.usage"));
        };
        let reply = match enabled {
            None => self.call(methods::AUTOSTART_GET, json!({})),
            Some(enabled) => self.call(methods::AUTOSTART_SET, json!({ fields::ENABLED: enabled })),
        };
        match reply {
            Ok(reply) => {
                for line in autostart_lines(&reply) {
                    self.notice(line);
                }
            }
            Err(error) => self.fail(&error),
        }
    }
}

#[cfg(test)]
#[path = "settings_write_tests.rs"]
mod tests;
