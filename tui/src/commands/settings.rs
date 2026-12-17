//! 终端里只读的设置与诊断：
//!
//! - `/settings`（中文别名在语言包）：设置按图形版设置的分组列出来，说明去哪改（[`table`]；宿主开放了的组
//!   指向 `/settings <组>`）；末尾「终端里可以改」一段是与图形版共用的界面偏好，`/settings expand [on|off]`
//!   切换（`app::ui_prefs`），再列出宿主允许在终端改的组，`/settings <组>` 打开那一组的可写面板
//!   （`crate::settings_edit`）；
//! - `/diag`：上次退出情况与日志包（[`diag`]）；
//! - `/settings shell` 等：终端里能改的几项（[`write`]，支10b）；
//! - `/status` 末尾的安全设置只读行（[`status_safety`]）；
//! - 宿主现在能做哪些事（`hello.host.runtime_caps`）和 Q-262 浏览器一句，`/settings`、`/status` 共用；
//! - 系统凭据库不可用（宿主 `system_store`，或凭据改存本机文件）时 `/settings`、`/diag` 各说一句。
//!
//! 输出都进对话区：分组标题用分隔线，条目用提示块（窄窗口自动折行、能往上翻），不加浮层。

#[path = "diag.rs"]
mod diag;
#[path = "status_safety.rs"]
mod status_safety;
#[path = "settings_table.rs"]
mod table;
#[path = "settings_write.rs"]
mod write;

use crate::app::App;
use crate::i18n::t;
use crate::protocol::host_info::{
    self, RuntimeCaps, CAP_AGENT_BROWSER, CAP_AVAILABLE, CAP_BROWSER_USER_SESSION,
    CAP_DESKTOP_NOTIFY, CAP_SCREEN_CAPTURE,
};
use crate::settings_edit::Section;
use crate::transcript::Block;
use table::{Entry, How, GROUPS};

/// `/diag` 的命令名（`/settings` 与它共用一条分派）。
pub(super) const DIAG_COMMAND: &str = "diag";
/// `/settings` 的命令名（列可写的组时拼「/settings <组>」）。
const SETTINGS_COMMAND: &str = "settings";

/// 能力名 → 显示名的语言键。
const CAP_LABELS: [(&str, &str); 4] = [
    (CAP_SCREEN_CAPTURE, "tui:caps.field.screenCapture"),
    (CAP_AGENT_BROWSER, "tui:caps.field.agentBrowser"),
    (CAP_DESKTOP_NOTIFY, "tui:caps.field.desktopNotify"),
    (
        CAP_BROWSER_USER_SESSION,
        "tui:caps.field.browserUserSession",
    ),
];
/// 取值 → 显示名的语言键；不认识的取值原样显示。
const CAP_VALUE_LABELS: [(&str, &str); 6] = [
    (CAP_AVAILABLE, "tui:caps.value.available"),
    ("unavailable", "tui:caps.value.unavailable"),
    ("no_display", "tui:caps.value.noDisplay"),
    ("no_permission", "tui:caps.value.noPermission"),
    ("unsupported", "tui:caps.value.unsupported"),
    ("no_session", "tui:caps.value.noSession"),
];

/// 查表取显示名：`raw` 在表里就按当前语言取，不在就原样显示（`/diag`、`/status` 也用）。
fn label(table: &[(&str, &str)], raw: &str) -> String {
    table
        .iter()
        .find(|(name, _)| *name == raw)
        .map_or_else(|| raw.to_owned(), |(_, key)| t(key))
}

/// 一条清单的说明：「名字：去哪改」。`writable` 是宿主开不开放这一组（[`How::Edit`] 据此选说法）。
fn entry_text(entry: &Entry, writable: &dyn Fn(Section) -> bool) -> String {
    t!(
        "tui:settings.entry",
        name = t(entry.name),
        how = how_text(&entry.how, writable)
    )
}

fn how_text(how: &How, writable: &dyn Fn(Section) -> bool) -> String {
    let separator = t("tui:settings.commandSeparator");
    match how {
        How::Gui => t("tui:settings.how.gui"),
        How::Agent => t("tui:settings.how.agent"),
        How::Partly(commands) => t!(
            "tui:settings.how.partly",
            commands = commands.join(&separator)
        ),
        How::Note(key) => t(key),
        How::Edit {
            section,
            also,
            note,
            otherwise,
        } => {
            if !writable(*section) {
                return how_text(otherwise, writable);
            }
            let mut commands = vec![format!("/{SETTINGS_COMMAND} {}", section.name())];
            commands.extend(also.iter().map(|command| (*command).to_owned()));
            t!(note, commands = commands.join(&separator))
        }
    }
}

/// 「宿主现在：截屏 可用，…」一行。
pub(super) fn caps_line(caps: &RuntimeCaps) -> String {
    let items: Vec<String> = caps
        .iter()
        .map(|(field, value)| {
            t!(
                "tui:caps.item",
                name = label(&CAP_LABELS, field),
                value = label(&CAP_VALUE_LABELS, value)
            )
        })
        .collect();
    t!(
        "tui:caps.line",
        items = items.join(&t("tui:settings.commandSeparator"))
    )
}

/// Q-262 那一句要不要说：宿主报了 `browser_user_session` 就按它（不是 `available` 才说）；
/// 没报（老宿主）时只在纯终端宿主（`hello.headless`）上说。
pub(super) fn browser_note_needed(caps: Option<&RuntimeCaps>, headless: Option<bool>) -> bool {
    let reported = caps.and_then(|caps| {
        caps.iter()
            .find(|(field, _)| *field == CAP_BROWSER_USER_SESSION)
            .map(|(_, value)| value != CAP_AVAILABLE)
    });
    reported.unwrap_or(headless == Some(true))
}

impl App {
    /// `/settings` 与 `/diag` 的入口（命令表里各一条，分派共用一行）。
    pub(super) fn settings_command(&mut self, name: &str, args: &str) {
        if name == DIAG_COMMAND {
            return self.diag_command(args);
        }
        if let Some(arg) = crate::app::ui_prefs::expand_args(args) {
            return self.expand_folds_command(arg);
        }
        // 终端里能改的几项（`/settings shell` 等，支10b）；别的子命令交给分区面板。
        if self.settings_write_command(args) {
            return;
        }
        if !args.trim().is_empty() {
            return self.settings_section_command(args);
        }
        self.notice(t("tui:settings.heading"));
        for group in GROUPS {
            self.transcript.push(Block::Divider(t(group.title)));
            for entry in group.entries {
                let text = entry_text(entry, &|section| self.settings_writable(section));
                self.notice(text);
            }
        }
        self.ui_prefs_section();
        let keyring = self.keyring_now();
        let mut host_now = self.host_now_lines();
        // 手机中转（只读一行）：宿主列了 `mobile.relay`、总闸开着（状态里带 `relay`）才有。
        host_now.extend(self.mobile.relay_line());
        if !host_now.is_empty() || keyring.is_some() {
            self.transcript
                .push(Block::Divider(t("tui:settings.group.host")));
        }
        for line in host_now {
            self.notice(line);
        }
        self.keyring_notice(keyring);
        let writable = self.writable_section_commands();
        if !writable.is_empty() {
            self.notice(t!(
                "tui:settingsEdit.available",
                commands = writable.join(&t("tui:settings.commandSeparator"))
            ));
        }
    }

    /// `/settings <组>`：认得就开面板（宿主没开放时面板那边提示），不认得列出全部组名。
    fn settings_section_command(&mut self, args: &str) {
        match Section::parse(args) {
            Some(section) => self.settings_edit_open(section),
            None => {
                let names: Vec<&str> = Section::ALL.iter().map(|s| s.name()).collect();
                self.notice(t!(
                    "tui:settingsEdit.unknownSection",
                    name = args.trim(),
                    sections = names.join(&t("tui:settings.commandSeparator"))
                ));
            }
        }
    }

    /// 宿主允许在终端改的组，写成「/settings <组>」。
    fn writable_section_commands(&self) -> Vec<String> {
        Section::ALL
            .into_iter()
            .filter(|section| self.settings_writable(*section))
            .map(|section| format!("/{SETTINGS_COMMAND} {}", section.name()))
            .collect()
    }

    /// 宿主现在能做哪些事 + Q-262 一句（`/settings`、`/status` 末尾）；都没有时为空。
    pub(super) fn host_now_lines(&self) -> Vec<String> {
        let caps = host_info::runtime_caps();
        let mut lines: Vec<String> = caps.iter().map(caps_line).collect();
        if browser_note_needed(caps.as_ref(), self.host_headless) {
            lines.push(t("tui:settings.browserNote"));
        }
        lines
    }
}

#[cfg(test)]
#[path = "settings_tests.rs"]
mod tests;
