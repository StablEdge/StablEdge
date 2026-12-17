//! 终端跟随图形版的界面语言（`docs/tui/终端版多语言约定.md` §2）。
//!
//! 语言来源与网页窗口标题同源：UI 偏好 `ui.locale`，`system` 或缺失时取 OS 语言
//! （[`title_i18n::current_tag`]）。
//!
//! - `hello` 应答带 `ui_locale`（15 种界面语言之一），客户端据此 `set_locale`；
//! - 图形版改语言走 `ui_pref_set`，写成功后调 [`on_preference_set`]：更新宿主渲染 `message`
//!   用的语言，并向所有终端广播 `ui_locale_changed`；纯终端的 `ui_locale.set`（[`super::locale_set`]）
//!   写完也走它。
//! - 换账号后（`ui.locale` 按账号存）由 [`super::auth_watch`] 调 [`republish_if_changed`]：重算一次，
//!   和上次告诉终端的不一样才推。

use std::sync::Mutex;

use serde_json::json;

use super::broadcast;
use super::protocol::events;
use super::text;
use crate::plugin::window::web::title_i18n;

/// `hello` 应答与 `ui_locale_changed` 推送里的语言字段。
pub(super) const UI_LOCALE_FIELD: &str = "ui_locale";

/// 上次告诉终端的语言（`hello` 应答或 `ui_locale_changed`）；`None` 是还没告诉过。
static LAST: Mutex<Option<&'static str>> = Mutex::new(None);

/// 按当前账号的偏好重算语言，顺带记成宿主渲染 `message` 的语言。
fn resolve() -> &'static str {
    let tag = title_i18n::current_tag(crate::host::try_app_state());
    text::set_locale(&tag)
}

/// 记下告诉终端的语言，返回和上次比变没变。
fn remember(locale: &'static str) -> bool {
    record(&mut LAST.lock().unwrap_or_else(|e| e.into_inner()), locale)
}

fn record(last: &mut Option<&'static str>, locale: &'static str) -> bool {
    let changed = *last != Some(locale);
    *last = Some(locale);
    changed
}

/// 当前界面语言（已映射到支持的语言）：`hello` 应答用，同时记成「上次告诉终端的」。
pub(super) fn current() -> &'static str {
    let locale = resolve();
    remember(locale);
    locale
}

/// 写 UI 偏好成功后调用（图形版 `ui_pref_set`、终端 `ui_locale.set`）；只关心 `ui.locale`，
/// 其余键直接忽略。返回映射后的语言。
pub(crate) fn on_preference_set(key: &str, value: &str) -> Option<&'static str> {
    if key != title_i18n::PREF_KEY_UI_LOCALE {
        return None;
    }
    let tag = title_i18n::resolve_tag(Some(value), title_i18n::system_tag);
    let locale = text::set_locale(&tag);
    remember(locale);
    broadcast::publish(events::UI_LOCALE_CHANGED, changed_payload(locale));
    Some(locale)
}

/// D4：登录态换了以后重算一次；和上次告诉终端的不同才推 `ui_locale_changed`。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(super) fn republish_if_changed() {
    let locale = resolve();
    if remember(locale) {
        broadcast::publish(events::UI_LOCALE_CHANGED, changed_payload(locale));
    }
}

fn changed_payload(locale: &str) -> serde_json::Value {
    json!({ UI_LOCALE_FIELD: locale })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn payload_carries_the_mapped_locale() {
        assert_eq!(changed_payload("en-US")[UI_LOCALE_FIELD], "en-US");
    }

    #[test]
    fn record_reports_changes_only() {
        let mut last = None;
        assert!(record(&mut last, "ja-JP"));
        assert!(!record(&mut last, "ja-JP"));
        assert!(record(&mut last, "en-US"));
        assert!(!record(&mut last, "en-US"));
    }
}
