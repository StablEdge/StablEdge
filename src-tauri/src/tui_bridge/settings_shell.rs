//! N18 默认终端 shell（方案 C 支10b）：`settings.default_shell.get` / `.set`，常量在
//! `protocol_settings.rs`，前缀 `settings.` 归 [`super::settings`] 分派，再转到这里。
//!
//! 业务在两种宿主共用的 `terminal::default_shell_core`（规则同图形版「系统与插件 › 默认终端」）；
//! 这里只解析参数、拿账号写入守卫（同 `ui_pref_set` / `ui_locale.set`）、把校验结果翻成桥错误。
//! 写完由 core 向图形版前端推 `ui_pref_changed`（图形版设置页实时刷新），再发
//! `settings_changed{section: "default_shell"}`。

use serde_json::Value;

use super::protocol::settings::{capabilities, codes, fields};
use super::protocol::{codes as bridge_codes, BridgeError, BridgeResult};
use super::protocol_settings_write::codes::SETTINGS_INVALID;
use super::text::localized;
use crate::commands::scope_guard::account_write_guard_sync;
use crate::settings_core::SettingsInitiator;
use crate::terminal::default_shell_core::{self as core, ChangeProblem, DefaultShellChange};

/// 写偏好的操作名（作用域守卫日志用）。
const OPERATION: &str = "tui.settings.default_shell.set";
/// 可选类型在文案里的分隔。
const KINDS_SEPARATOR: &str = ", ";

/// 文案键（`tui.json` 的 `bridge.*`）。
pub(super) mod keys {
    pub const VALUE_INVALID: &str = "tui:bridge.settingsShellValueInvalid";
    pub const NOT_EDITABLE: &str = "tui:bridge.settingsShellNotEditable";
    pub const NOTHING_TO_CHANGE: &str = "tui:bridge.settingsShellNothing";
}

/// 本族的能力串（两种宿主都列）。
pub(super) fn capabilities() -> [&'static str; 1] {
    [capabilities::DEFAULT_SHELL]
}

fn unavailable() -> BridgeError {
    localized(
        codes::SETTINGS_UNAVAILABLE,
        super::settings::keys::SETTINGS_UNAVAILABLE,
        &[],
    )
}

/// 参数取值不合法（`field` 是哪个参数）。
pub(super) fn value_invalid(field: &str) -> BridgeError {
    let allowed = core::view(&core::StoredPrefs::default(), true)
        .kinds
        .join(KINDS_SEPARATOR);
    localized(
        SETTINGS_INVALID,
        keys::VALUE_INVALID,
        &[("name", field), ("allowed", &allowed)],
    )
    .with_field(fields::FIELD, field)
}

fn problem_error(problem: ChangeProblem) -> BridgeError {
    match problem {
        ChangeProblem::NotEditable => localized(bridge_codes::UNSUPPORTED, keys::NOT_EDITABLE, &[]),
        ChangeProblem::Empty => localized(bridge_codes::BAD_REQUEST, keys::NOTHING_TO_CHANGE, &[]),
        ChangeProblem::BadKind => value_invalid(fields::KIND),
    }
}

/// 取一个可选字符串：没给或 `null` 是不改；给了别的类型算不合法。空串保留（命令行空串 = 恢复默认）。
fn optional_text(parent: &Value, key: &str, field: &str) -> Result<Option<String>, BridgeError> {
    match parent.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) => Ok(Some(text.clone())),
        Some(_) => Err(value_invalid(field)),
    }
}

/// 解析 `settings.default_shell.set` 的参数（纯函数）。
pub(super) fn parse_change(params: &Value) -> Result<DefaultShellChange, BridgeError> {
    let kind = optional_text(params, fields::KIND, fields::KIND)?;
    let lines = match params.get(fields::COMMAND_LINES) {
        None | Some(Value::Null) => Value::Null,
        Some(object @ Value::Object(_)) => object.clone(),
        Some(_) => return Err(value_invalid(fields::COMMAND_LINES)),
    };
    Ok(DefaultShellChange {
        kind,
        power_shell: optional_text(&lines, fields::POWER_SHELL, fields::COMMAND_LINES)?,
        cmd: optional_text(&lines, fields::CMD, fields::COMMAND_LINES)?,
    })
}

fn to_json(view: &core::DefaultShellView) -> BridgeResult {
    serde_json::to_value(view).map_err(|_| unavailable())
}

pub(super) fn get() -> BridgeResult {
    let state = crate::host::try_app_state().ok_or_else(unavailable)?;
    to_json(&core::read(&state.user_root()))
}

pub(super) fn set(params: &Value) -> BridgeResult {
    let change = parse_change(params)?;
    let writes = core::plan_writes(&change, core::editable()).map_err(problem_error)?;
    let state = crate::host::try_app_state().ok_or_else(unavailable)?;
    let token = state
        .issue_account_scope_token()
        .ok_or_else(|| localized(bridge_codes::NOT_READY, super::mobile::keys::BUSY, &[]))?;
    let _guard = account_write_guard_sync(state, &token, OPERATION)?;
    let root = state.user_root();
    core::apply(&root, &writes, SettingsInitiator::Terminal)?;
    to_json(&core::read(&root))
}

#[cfg(test)]
#[path = "settings_shell_tests.rs"]
mod tests;
