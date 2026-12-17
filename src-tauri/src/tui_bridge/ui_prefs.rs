//! 终端跟随图形版的界面偏好（现在只有「展开所有执行过程」），结构照 [`super::locale`]。
//!
//! 偏好按账号存在 UI 偏好表（`commands/ui_preferences.rs`），键与取值见 `protocol_ui_prefs.rs`：
//!
//! - `hello.host.ui_prefs` 带当前值（[`hello`]），客户端据此定工具组默认展不展开；
//! - 图形版改设置走 `ui_pref_set`，写成功后调 [`on_preference_set`]：只认这里的键，向所有终端广播
//!   `ui_prefs_changed`；终端自己的 `settings.ui_pref.set`（[`super::ui_prefs_set`]）写完也走它；
//! - 换账号后由 [`super::auth_watch`] 调 [`republish_if_changed`]：重读一次，和上次告诉终端的不同才推。
//!
//! 能力串 `settings.ui_prefs` 两种宿主都列（[`CAPABILITIES`]）。

use std::sync::Mutex;

use serde_json::{json, Value};

use super::broadcast;
use super::protocol_ui_prefs::fields::EXPAND_PROCESS_FOLDS as EXPAND_FIELD;
use super::protocol_ui_prefs::{capabilities, events, methods, prefs};
use crate::commands::ui_preferences::read_preference;

/// `hello.host.capabilities` 里本项的能力串（`host_caps::SECTIONS` 追加）。
pub(super) const CAPABILITIES: [&str; 1] = [capabilities::UI_PREFS];

/// 上次告诉终端的「展开所有执行过程」（`hello` 或 `ui_prefs_changed`）；`None` 是还没告诉过。
static LAST: Mutex<Option<bool>> = Mutex::new(None);

/// 这个方法归不归这里分派（`routes.rs` 排在 `settings.` 前缀那一族前面）。
pub(super) fn handles(method: &str) -> bool {
    method == methods::UI_PREF_SET
}

/// 偏好表里的原值 → 开关：只有 `"1"` 算开，其余（含缺失）按关。
pub(super) fn is_on(raw: Option<&str>) -> bool {
    raw == Some(prefs::ON)
}

/// 开关 → 写进偏好表的值（只写 `"1"` / `"0"`）。
pub(super) fn stored_value(on: bool) -> &'static str {
    if on {
        prefs::ON
    } else {
        prefs::OFF
    }
}

/// 按当前账号的偏好读一次；宿主还没就绪或读不出按关。
fn resolve() -> bool {
    let raw = crate::host::try_app_state()
        .and_then(|state| read_preference(&state.user_root(), prefs::EXPAND_PROCESS_FOLDS));
    is_on(raw.as_deref())
}

/// 记下告诉终端的值，返回和上次比变没变。
fn remember(on: bool) -> bool {
    record(&mut LAST.lock().unwrap_or_else(|e| e.into_inner()), on)
}

pub(super) fn record(last: &mut Option<bool>, on: bool) -> bool {
    let changed = *last != Some(on);
    *last = Some(on);
    changed
}

/// 快照、应答与推送共用的形状：`{expand_process_folds}`。
pub(super) fn payload(on: bool) -> Value {
    json!({ EXPAND_FIELD: on })
}

/// `hello.host.ui_prefs`：当前账号的偏好，同时记成「上次告诉终端的」。
pub(super) fn hello() -> Value {
    let on = resolve();
    remember(on);
    payload(on)
}

/// 写 UI 偏好成功后调用（图形版 `ui_pref_set`、终端 `settings.ui_pref.set`）；只关心
/// `chat.expandProcessFolds`，其余键直接忽略（返回 `None`）。返回映射后的开关。
pub(crate) fn on_preference_set(key: &str, value: &str) -> Option<bool> {
    if key != prefs::EXPAND_PROCESS_FOLDS {
        return None;
    }
    let on = is_on(Some(value));
    remember(on);
    broadcast::publish(events::UI_PREFS_CHANGED, payload(on));
    Some(on)
}

/// 登录态换了以后重读一次；和上次告诉终端的不同才推 `ui_prefs_changed`。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(super) fn republish_if_changed() {
    let on = resolve();
    if remember(on) {
        broadcast::publish(events::UI_PREFS_CHANGED, payload(on));
    }
}

#[cfg(test)]
#[path = "ui_prefs_tests.rs"]
mod tests;
