//! 默认终端 shell 的读与改（方案 C 支10b N18），两种宿主都编：纯终端 `settings.default_shell.*`
//! （`tui_bridge/settings_shell.rs`）经这里读写，规则逐条对齐图形版「设置 › 系统与插件 › 默认终端」
//! （`src/shared/prefs/terminalPrefs.ts`、`SystemTab.tsx::SystemTerminalPage`）：
//!
//! - 类型只能选 PowerShell / CMD（`from_pref_str` 认得的别名写回规范值）；偏好里的非法值按 PowerShell 显示；
//! - 命令行去掉首尾空白再存；空串等于「恢复默认」，写入默认命令行（同图形版的重置按钮）；
//! - 偏好里还是旧版默认命令行（`-NoProfile` / `/D`）的，按新默认显示；
//! - 非 Windows 平台只有 Bash，不可改（`resolve_shell` 在那里本来就忽略这三个键）。
//!
//! 写完每个键向图形版前端推一条 `ui_pref_changed`（`docs/events.md` §2.71，带值，图形版设置页只订这一个）；
//! 写完一批再发一条 `settings_changed{section: "default_shell"}`（只带字段名 `kind` / `command_lines`，
//! 给终端 `/settings` 等重读）。图形版经 `ui_pref_set` 改这三个键时由 [`on_preference_set`] 补发后一条。
//! 账号写入守卫由调用方先拿（同 `ui_pref_set`）。

use std::path::Path;

use serde::Serialize;

use super::settings::{
    PREF_KEY_CMD_COMMAND_LINE, PREF_KEY_DEFAULT_SHELL, PREF_KEY_POWERSHELL_COMMAND_LINE,
};
use super::types::TerminalShellKind;
use crate::commands::error::CommandResult;
use crate::commands::ui_preferences::{publish_ui_pref_changed, read_preference, write_preference};
use crate::settings_core::{notify, SettingsInitiator};
use crate::tui_bridge::protocol_settings_write::sections;

/// 偏好里的 shell 取值（与 `TerminalShellKind` 的 serde `snake_case` 一致）。
pub const KIND_POWER_SHELL: &str = "power_shell";
pub const KIND_CMD: &str = "cmd";
pub const KIND_BASH: &str = "bash";
/// Windows 上可选的类型（图形版下拉框同两项）。
const WINDOWS_KINDS: [&str; 2] = [KIND_POWER_SHELL, KIND_CMD];
/// 其他平台只有 Bash。
const OTHER_KINDS: [&str; 1] = [KIND_BASH];

/// 默认命令行（与前端 `DEFAULT_TERMINAL_*_COMMAND_LINE` 一致）。
pub const DEFAULT_POWERSHELL_COMMAND_LINE: &str = "powershell.exe -NoLogo -NoExit";
pub const DEFAULT_CMD_COMMAND_LINE: &str = "cmd.exe /Q /K";
/// 旧版默认命令行：读到时按新默认显示（与前端 `LEGACY_TERMINAL_*_COMMAND_LINE` 一致）。
const LEGACY_POWERSHELL_COMMAND_LINE: &str = "powershell.exe -NoLogo -NoProfile -NoExit";
const LEGACY_CMD_COMMAND_LINE: &str = "cmd.exe /Q /D /K";

/// `settings_changed{section: "default_shell"}` 的字段名（与桥 `settings.default_shell.*` 的参数名一致，测试对齐）。
pub const CHANGED_FIELD_KIND: &str = "kind";
pub const CHANGED_FIELD_COMMAND_LINES: &str = "command_lines";

/// 两种 shell 的启动命令行（已套默认值）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CommandLines {
    pub power_shell: String,
    pub cmd: String,
}

/// `settings.default_shell.get` 的应答。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DefaultShellView {
    pub kind: &'static str,
    pub kinds: Vec<&'static str>,
    pub command_lines: CommandLines,
    /// 本平台能不能改（非 Windows 为 `false`）。
    pub editable: bool,
}

/// 偏好表里的三个原值。
#[derive(Debug, Default, Clone)]
pub struct StoredPrefs {
    pub kind: Option<String>,
    pub power_shell: Option<String>,
    pub cmd: Option<String>,
}

/// 一次要改的项；`None` 是不改。命令行给空串（去空白后）等于恢复默认。
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct DefaultShellChange {
    pub kind: Option<String>,
    pub power_shell: Option<String>,
    pub cmd: Option<String>,
}

/// 改不了的原因。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChangeProblem {
    /// 本平台不可改（非 Windows）。
    NotEditable,
    /// 一项都没给。
    Empty,
    /// 类型不是 PowerShell / CMD。
    BadKind,
}

/// 本平台能不能改：平台默认是 Bash 的就不能（复用 `default_for_platform`，不另写平台判断）。
pub fn editable() -> bool {
    TerminalShellKind::default_for_platform() != TerminalShellKind::Bash
}

fn kind_str(kind: TerminalShellKind) -> &'static str {
    match kind {
        TerminalShellKind::PowerShell => KIND_POWER_SHELL,
        TerminalShellKind::Cmd => KIND_CMD,
        TerminalShellKind::Bash => KIND_BASH,
    }
}

/// 套默认值：没配、空串或旧版默认都显示新默认。
fn command_line_or_default(stored: Option<&str>, legacy: &str, default: &str) -> String {
    match stored {
        Some(value) if !value.is_empty() && value != legacy => value.to_owned(),
        _ => default.to_owned(),
    }
}

/// 由偏好原值拼应答（纯函数）。
pub fn view(stored: &StoredPrefs, editable: bool) -> DefaultShellView {
    let kind = if editable {
        // 与前端 `defaultTerminalShell` 一样只认这三个字面值，其余按 PowerShell。
        match stored.kind.as_deref() {
            Some(KIND_CMD) => KIND_CMD,
            Some(KIND_BASH) => KIND_BASH,
            _ => KIND_POWER_SHELL,
        }
    } else {
        KIND_BASH
    };
    let kinds = if editable {
        WINDOWS_KINDS.to_vec()
    } else {
        OTHER_KINDS.to_vec()
    };
    DefaultShellView {
        kind,
        kinds,
        command_lines: CommandLines {
            power_shell: command_line_or_default(
                stored.power_shell.as_deref(),
                LEGACY_POWERSHELL_COMMAND_LINE,
                DEFAULT_POWERSHELL_COMMAND_LINE,
            ),
            cmd: command_line_or_default(
                stored.cmd.as_deref(),
                LEGACY_CMD_COMMAND_LINE,
                DEFAULT_CMD_COMMAND_LINE,
            ),
        },
        editable,
    }
}

fn normalized_command_line(value: &str, default: &str) -> String {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        default.to_owned()
    } else {
        trimmed.to_owned()
    }
}

/// 校验并算出要写的键值（纯函数）；有一项不合法就一项都不写。
pub fn plan_writes(
    change: &DefaultShellChange,
    editable: bool,
) -> Result<Vec<(&'static str, String)>, ChangeProblem> {
    if !editable {
        return Err(ChangeProblem::NotEditable);
    }
    let mut writes = Vec::new();
    if let Some(raw) = change.kind.as_deref() {
        let kind = TerminalShellKind::from_pref_str(raw)
            .map(kind_str)
            .filter(|kind| WINDOWS_KINDS.contains(kind))
            .ok_or(ChangeProblem::BadKind)?;
        writes.push((PREF_KEY_DEFAULT_SHELL, kind.to_owned()));
    }
    if let Some(value) = change.power_shell.as_deref() {
        let value = normalized_command_line(value, DEFAULT_POWERSHELL_COMMAND_LINE);
        writes.push((PREF_KEY_POWERSHELL_COMMAND_LINE, value));
    }
    if let Some(value) = change.cmd.as_deref() {
        writes.push((
            PREF_KEY_CMD_COMMAND_LINE,
            normalized_command_line(value, DEFAULT_CMD_COMMAND_LINE),
        ));
    }
    if writes.is_empty() {
        return Err(ChangeProblem::Empty);
    }
    Ok(writes)
}

/// 读当前账号的三个偏好。
pub fn read_stored(user_root: &Path) -> StoredPrefs {
    StoredPrefs {
        kind: read_preference(user_root, PREF_KEY_DEFAULT_SHELL),
        power_shell: read_preference(user_root, PREF_KEY_POWERSHELL_COMMAND_LINE),
        cmd: read_preference(user_root, PREF_KEY_CMD_COMMAND_LINE),
    }
}

/// 当前账号的默认 shell 设置。
pub fn read(user_root: &Path) -> DefaultShellView {
    view(&read_stored(user_root), editable())
}

/// 逐个写入，每写成一个就推一条 `ui_pref_changed`；中途失败时已写的保留（同图形版逐键保存）。
/// 写成了的（失败时是失败前那几个）再合发一条 `settings_changed{section: "default_shell"}`。
pub fn apply(
    user_root: &Path,
    writes: &[(&'static str, String)],
    initiator: SettingsInitiator,
) -> CommandResult<()> {
    let mut written: Vec<&str> = Vec::new();
    let result = writes
        .iter()
        .try_for_each(|(key, value)| -> CommandResult<()> {
            write_preference(user_root, key, value)?;
            publish_ui_pref_changed(key, value);
            written.push(*key);
            Ok(())
        });
    notify_written(&written, initiator);
    result
}

/// 写过的偏好键 → `settings_changed` 的字段名（纯函数）：写过类型报 `kind`，写过任一命令行报
/// `command_lines`；不是这三个键的忽略。
pub fn changed_fields(written: &[&str]) -> Vec<&'static str> {
    let mut fields = Vec::new();
    if written.contains(&PREF_KEY_DEFAULT_SHELL) {
        fields.push(CHANGED_FIELD_KIND);
    }
    let command_line_keys = [PREF_KEY_POWERSHELL_COMMAND_LINE, PREF_KEY_CMD_COMMAND_LINE];
    if written.iter().any(|key| command_line_keys.contains(key)) {
        fields.push(CHANGED_FIELD_COMMAND_LINES);
    }
    fields
}

fn notify_written(written: &[&str], initiator: SettingsInitiator) {
    let fields = changed_fields(written);
    if !fields.is_empty() {
        notify::changed_in_host(sections::DEFAULT_SHELL, &fields, initiator);
    }
}

/// 图形版 `ui_pref_set` 写成一个键后调：是默认终端的三个键之一就发 `settings_changed`，别的键无操作。
pub fn on_preference_set(key: &str, initiator: SettingsInitiator) {
    notify_written(&[key], initiator);
}

#[cfg(test)]
#[path = "default_shell_core_tests.rs"]
mod tests;
