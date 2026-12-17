//! `settings.ui_pref.set`：终端里改一项与图形版共用的界面偏好（结构照 [`super::locale_set`]）。
//!
//! `key` 走白名单（[`ALLOWED`]，现在只有 `expand_process_folds`），`value` 必须是布尔；拿账号作用域
//! 令牌与写入守卫后写当前账号的偏好（与图形版 `ui_pref_set` 同一个写入函数，只写 `"1"` / `"0"`），
//! 再经 [`super::ui_prefs::on_preference_set`] 广播 `ui_prefs_changed`。两种宿主都支持。
//!
//! 写成后另照 `terminal::default_shell_core::apply` 的做法推 `ui_pref_changed`（`docs/events.md` §2.71，Q-276）：
//! 桥上的 `ui_prefs_changed` 只发给终端客户端，§2.71 发给图形版窗口与宿主内订阅方，图形版的
//! ui_prefs 镜像据此实时更新。

use serde_json::Value;

use super::protocol::{codes, BridgeError, BridgeResult};
use super::protocol_ui_prefs::{fields, prefs};
use super::text::localized;
use super::ui_prefs;
use crate::commands::scope_guard::account_write_guard_sync;
use crate::commands::ui_preferences::{publish_ui_pref_changed, write_preference};

/// 写偏好的操作名（作用域守卫日志用）。
const OPERATION: &str = "tui.settings.ui_pref.set";

/// 白名单：桥上的 `key` → 偏好表里的键。
const ALLOWED: [(&str, &str); 1] = [(fields::EXPAND_PROCESS_FOLDS, prefs::EXPAND_PROCESS_FOLDS)];

/// 桥上的 `key` 对应的偏好键；不在白名单里为 `None`（逐字匹配）。
pub(super) fn pref_key(key: &str) -> Option<&'static str> {
    ALLOWED
        .iter()
        .find(|(wire, _)| *wire == key)
        .map(|(_, pref)| *pref)
}

fn bad_param(name: &str) -> BridgeError {
    localized(
        codes::BAD_REQUEST,
        super::mode::keys::BAD_PARAM,
        &[("name", name)],
    )
}

/// 取出并校验参数：（偏好键, 开关）。
pub(super) fn parse(params: &Value) -> Result<(&'static str, bool), BridgeError> {
    let key = params
        .get(fields::KEY)
        .and_then(Value::as_str)
        .and_then(pref_key)
        .ok_or_else(|| bad_param(fields::KEY))?;
    let on = params
        .get(fields::VALUE)
        .and_then(Value::as_bool)
        .ok_or_else(|| bad_param(fields::VALUE))?;
    Ok((key, on))
}

pub(super) fn set(params: &Value) -> BridgeResult {
    let (key, on) = parse(params)?;
    let not_ready = || localized(codes::NOT_READY, super::mobile::keys::BUSY, &[]);
    let state = crate::host::try_app_state().ok_or_else(not_ready)?;
    let token = state.issue_account_scope_token().ok_or_else(not_ready)?;
    let _guard = account_write_guard_sync(state, &token, OPERATION)?;
    let raw = ui_prefs::stored_value(on);
    write_preference(&state.user_root(), key, raw)?;
    publish_ui_pref_changed(key, raw);
    let applied = ui_prefs::on_preference_set(key, raw).unwrap_or(on);
    Ok(ui_prefs::payload(applied))
}

#[cfg(test)]
#[path = "ui_prefs_set_tests.rs"]
mod tests;
