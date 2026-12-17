//! 发给手机的状态行（`Conversation.now`）：bridgeStatusText.ts `phoneStatusText` +
//! chatCards/localizedStatus.ts `localizedStatus`。sidecar 的状态是 `@i18n:<key>[:<arg>…]` 引用，
//! 按宿主界面语言翻好再发；任何情况下都不把 `@i18n:` 原样发出去。
//!
//! 兜底选「思考中」文案（`status.thinking`），不选键名最后一段：TS 对未知 / 空键就回落它，
//! 键名末段是英文标识（`llmRetry`），对手机用户没有意义。

use super::budget::{js_number_parse, js_number_text};
use super::Texts;

/// streamStatus.ts `STATUS_I18N_PREFIX` / `STATUS_I18N_ARG_SEPARATOR`。
const STATUS_I18N_PREFIX: &str = "@i18n:";
const STATUS_I18N_ARG_SEPARATOR: char = ':';
/// localizedStatus.ts `DEFAULT_STATUS_KEY`。
const DEFAULT_STATUS_KEY: &str = "status.thinking";
/// 带位置参数的状态键 → 插值参数名（localizedStatus.ts `STATUS_ARG_NAMES`）。
const STATUS_ARG_NAMES: &[(&str, &[&str])] = &[
    ("status.llmRetry", &["attempt", "maxAttempts"]),
    ("status.llmThinkingDowngrade", &["attempt", "maxAttempts"]),
    ("status.sandboxPreparing", &["processed"]),
    ("status.sandboxResuming", &["processed"]),
];

/// localizedStatus.ts `localizedStatus`：引用按键翻译，未知 / 空键回落「思考中」；不带前缀的原样。
/// 位置参数按 `Number(arg) || 0` 取值。
fn localized_status(status: &str, texts: Texts) -> String {
    let fallback = texts.chat(DEFAULT_STATUS_KEY, &[]).unwrap_or_default();
    let Some(reference) = status.strip_prefix(STATUS_I18N_PREFIX) else {
        return status.to_owned();
    };
    let mut parts = reference.split(STATUS_I18N_ARG_SEPARATOR);
    let key = parts.next().unwrap_or_default();
    if key.is_empty() {
        return fallback;
    }
    let args: Vec<&str> = parts.collect();
    let names = STATUS_ARG_NAMES
        .iter()
        .find(|(name, _)| *name == key)
        .map_or(&[][..], |(_, names)| *names);
    let values: Vec<(&str, String)> = names
        .iter()
        .enumerate()
        .map(|(index, name)| {
            let number = args.get(index).map_or(f64::NAN, |arg| js_number_parse(arg));
            let number = if number.is_nan() { 0.0 } else { number };
            (*name, js_number_text(number))
        })
        .collect();
    let params: Vec<(&str, &str)> = values
        .iter()
        .map(|(name, value)| (*name, value.as_str()))
        .collect();
    texts.chat(key, &params).unwrap_or(fallback)
}

/// bridgeStatusText.ts `phoneStatusText`：状态行翻成宿主语言；结果仍是 `@i18n:` 引用时为空串。
pub fn phone_status_text(status: Option<&str>, texts: Texts) -> String {
    let Some(status) = status.filter(|status| !status.is_empty()) else {
        return String::new();
    };
    let text = localized_status(status, texts);
    if text.starts_with(STATUS_I18N_PREFIX) {
        String::new()
    } else {
        text
    }
}
