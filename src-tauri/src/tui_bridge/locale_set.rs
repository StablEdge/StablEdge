//! C11 `ui_locale.set`（plan-c-t1b §6）：纯终端里改界面语言。
//!
//! 写当前账号的 `ui.locale` 偏好（与图形版 `ui_pref_set` 同一个写入函数），再调
//! [`super::locale::on_preference_set`] 换宿主语言并广播 `ui_locale_changed`。图形版宿主回
//! `TUI_BRIDGE_UNSUPPORTED`：图形版前端不会跟着偏好换语言（对齐稿 Q5），也不列这项能力。

use serde_json::{json, Value};

use super::locale::UI_LOCALE_FIELD;
use super::protocol::account::keys;
use super::protocol::{codes, required_str, BridgeError, BridgeResult};
use super::text::{self, localized};
use crate::commands::scope_guard::account_write_guard_sync;
use crate::commands::ui_preferences::write_preference;
use crate::plugin::window::web::title_i18n::PREF_KEY_UI_LOCALE;

/// 请求参数名。
const PARAM_LOCALE: &str = "locale";
/// 跟随系统（与前端 `LOCALE_PREF_SYSTEM` 一致）。
pub(super) const LOCALE_SYSTEM: &str = "system";
/// 写偏好的操作名（作用域守卫日志用）。
const OPERATION: &str = "tui.ui_locale.set";

/// 请求里的语言取值合不合法：`system` 或支持的界面语言之一（逐字匹配）。
pub(super) fn is_valid_locale(value: &str) -> bool {
    value == LOCALE_SYSTEM || stabledge_tui_client::i18n::supported_locales().contains(&value)
}

fn bad_locale() -> BridgeError {
    localized(
        codes::BAD_REQUEST,
        super::mode::keys::BAD_PARAM,
        &[("name", PARAM_LOCALE)],
    )
}

pub(super) fn set(params: &Value) -> BridgeResult {
    if !crate::host::role::is_terminal_host() {
        return Err(localized(
            codes::UNSUPPORTED,
            keys::LOCALE_SET_UNSUPPORTED,
            &[],
        ));
    }
    let value = required_str(params, PARAM_LOCALE)?;
    if !is_valid_locale(value) {
        return Err(bad_locale());
    }
    let state = crate::host::app_state();
    let token = state
        .issue_account_scope_token()
        .ok_or_else(|| localized(codes::NOT_READY, super::mobile::keys::BUSY, &[]))?;
    let _guard = account_write_guard_sync(state, &token, OPERATION)?;
    write_preference(&state.user_root(), PREF_KEY_UI_LOCALE, value)?;
    let locale =
        super::locale::on_preference_set(PREF_KEY_UI_LOCALE, value).unwrap_or_else(text::locale);
    Ok(json!({ UI_LOCALE_FIELD: locale }))
}

#[cfg(test)]
#[path = "locale_set_tests.rs"]
mod tests;
