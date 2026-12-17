//! 网页窗口标题里宿主写入的文案（「已拦截」提示与主机括号）按界面语言取值。
//!
//! 宿主 Rust 侧没有通用文案表，标题又由宿主直接写入窗口（不经前端 i18n），所以这里
//! 只做最小映射：zh-CN、zh-TW、ja-JP、en-US，其余语言回退 en-US。界面语言与前端同源：
//! UI 偏好 `ui.locale`（见 `src/i18n/constants.ts::PREF_KEY_UI_LOCALE`），
//! 值为 `system` 或缺失时取 OS 显示语言（`app_get_system_locale`）。

use crate::state::AppState;

/// 与前端 `PREF_KEY_UI_LOCALE` 一致。
pub(crate) const PREF_KEY_UI_LOCALE: &str = "ui.locale";
/// 与前端 `LOCALE_PREF_SYSTEM` 一致：跟随系统。
const LOCALE_PREF_SYSTEM: &str = "system";
/// 繁体中文标签前缀（与前端 `detectLocale.ts::mapLocaleTag` 一致，小写比较）。
#[cfg(feature = "gui")]
const TRADITIONAL_CHINESE_PREFIXES: &[&str] = &["zh-tw", "zh-hk", "zh-hant"];
#[cfg(feature = "gui")]
const CHINESE_PREFIX: &str = "zh";
/// 日语标签前缀（与前端 `detectLocale.ts::mapLocaleTag` 一致，小写比较）。
#[cfg(feature = "gui")]
const JAPANESE_PREFIX: &str = "ja";

#[cfg(feature = "gui")]
const BLOCKED_MARK_ZH_CN: &str = "已拦截";
#[cfg(feature = "gui")]
const BLOCKED_MARK_ZH_TW: &str = "已攔截";
#[cfg(feature = "gui")]
const BLOCKED_MARK_EN_US: &str = "Blocked";
#[cfg(feature = "gui")]
const BLOCKED_MARK_JA_JP: &str = "ブロック済み";
/// 中文用全角括号紧贴注册域；其他语言用半角括号并以空格隔开。
#[cfg(feature = "gui")]
const HOST_BRACKETS_CJK: (&str, &str) = ("（", "）");
#[cfg(feature = "gui")]
const HOST_BRACKETS_LATIN: (&str, &str) = (" (", ")");

/// 标题文案用到的界面语言。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TitleLocale {
    ZhCn,
    ZhTw,
    JaJp,
    EnUs,
}

#[cfg(feature = "gui")]
impl TitleLocale {
    /// BCP-47 风格标签（`zh-CN`、`zh_TW`、`en-US` 等）映射；不认识的一律回退 en-US。
    pub(crate) fn from_tag(tag: &str) -> Self {
        let normalized = tag.trim().replace('_', "-").to_ascii_lowercase();
        if TRADITIONAL_CHINESE_PREFIXES
            .iter()
            .any(|prefix| normalized.starts_with(prefix))
        {
            Self::ZhTw
        } else if normalized.starts_with(CHINESE_PREFIX) {
            Self::ZhCn
        } else if normalized.starts_with(JAPANESE_PREFIX) {
            Self::JaJp
        } else {
            Self::EnUs
        }
    }

    /// 导航被拦截时标题临时追加的提示。
    pub(crate) fn blocked_mark(self) -> &'static str {
        match self {
            Self::ZhCn => BLOCKED_MARK_ZH_CN,
            Self::ZhTw => BLOCKED_MARK_ZH_TW,
            Self::JaJp => BLOCKED_MARK_JA_JP,
            Self::EnUs => BLOCKED_MARK_EN_US,
        }
    }

    /// `{注册域}{开}{完整主机}{闭}` 里的开、闭括号。
    pub(crate) fn host_brackets(self) -> (&'static str, &'static str) {
        match self {
            Self::ZhCn | Self::ZhTw => HOST_BRACKETS_CJK,
            Self::EnUs | Self::JaJp => HOST_BRACKETS_LATIN,
        }
    }
}

/// 由 `ui.locale` 偏好值解析；`system` 或缺失时才调用 `system_locale` 查询 OS 语言。
#[cfg(feature = "gui")]
pub(crate) fn resolve(pref: Option<&str>, system_locale: impl FnOnce() -> String) -> TitleLocale {
    TitleLocale::from_tag(&resolve_tag(pref, system_locale))
}

/// 同 [`resolve`]，但返回原始标签（偏好值或 OS 语言），不映射成标题语言。
/// 终端桥按它取 15 种界面语言之一（`tui_bridge::locale`）。
pub(crate) fn resolve_tag(pref: Option<&str>, system_locale: impl FnOnce() -> String) -> String {
    match pref.map(str::trim) {
        Some(value) if !value.is_empty() && value != LOCALE_PREF_SYSTEM => value.to_owned(),
        _ => system_locale(),
    }
}

/// OS 当前显示语言（取不到为空串）。
pub(crate) fn system_tag() -> String {
    crate::commands::app_info::app_get_system_locale().unwrap_or_default()
}

/// `ui.locale` 偏好原值。没有 `AppState`（不应发生）时视同偏好缺失，按系统语言。
fn locale_preference(state: Option<&AppState>) -> Option<String> {
    state.and_then(|state| {
        crate::commands::ui_preferences::read_preference(&state.user_root(), PREF_KEY_UI_LOCALE)
    })
}

/// 当前界面语言的原始标签：读 `ui.locale` 偏好，`system` 或缺失时取 OS 语言。
pub(crate) fn current_tag(state: Option<&AppState>) -> String {
    resolve_tag(locale_preference(state).as_deref(), system_tag)
}

/// 当前界面语言：每次写标题时读取，用户切换语言后下一次导航即生效。
#[cfg(feature = "gui")]
pub(crate) fn current(state: Option<&AppState>) -> TitleLocale {
    resolve(locale_preference(state).as_deref(), system_tag)
}

#[cfg(all(test, feature = "gui"))]
mod tests {
    use super::*;

    fn no_system() -> String {
        panic!("explicit locale must not query the OS")
    }

    #[test]
    fn tags_map_to_supported_title_locales() {
        assert_eq!(TitleLocale::from_tag("zh-CN"), TitleLocale::ZhCn);
        assert_eq!(TitleLocale::from_tag("zh_CN"), TitleLocale::ZhCn);
        assert_eq!(TitleLocale::from_tag("zh-Hans-CN"), TitleLocale::ZhCn);
        assert_eq!(TitleLocale::from_tag("zh-TW"), TitleLocale::ZhTw);
        assert_eq!(TitleLocale::from_tag("zh-HK"), TitleLocale::ZhTw);
        assert_eq!(TitleLocale::from_tag("zh-Hant-TW"), TitleLocale::ZhTw);
        assert_eq!(TitleLocale::from_tag("en-US"), TitleLocale::EnUs);
        assert_eq!(TitleLocale::from_tag("ja-JP"), TitleLocale::JaJp);
        assert_eq!(TitleLocale::from_tag("ja"), TitleLocale::JaJp);
    }

    #[test]
    fn other_locales_fall_back_to_english() {
        for tag in ["fr-FR", "ar-EG", "ko-KR", "", "C"] {
            assert_eq!(TitleLocale::from_tag(tag), TitleLocale::EnUs, "{tag}");
        }
    }

    #[test]
    fn explicit_preference_wins_without_querying_os() {
        assert_eq!(resolve(Some("en-US"), no_system), TitleLocale::EnUs);
        assert_eq!(resolve(Some("zh-TW"), no_system), TitleLocale::ZhTw);
        assert_eq!(resolve(Some("de-DE"), no_system), TitleLocale::EnUs);
    }

    #[test]
    fn system_or_missing_preference_follows_os_locale() {
        assert_eq!(
            resolve(Some(LOCALE_PREF_SYSTEM), || "zh-CN".to_string()),
            TitleLocale::ZhCn
        );
        assert_eq!(resolve(None, || "en-GB".to_string()), TitleLocale::EnUs);
        assert_eq!(
            resolve(Some(" "), || "zh-HK".to_string()),
            TitleLocale::ZhTw
        );
        assert_eq!(resolve(None, String::new), TitleLocale::EnUs);
    }

    #[test]
    fn chinese_uses_full_width_brackets_and_others_half_width() {
        assert_eq!(TitleLocale::ZhCn.host_brackets(), ("（", "）"));
        assert_eq!(TitleLocale::ZhTw.host_brackets(), ("（", "）"));
        assert_eq!(TitleLocale::EnUs.host_brackets(), (" (", ")"));
        assert_eq!(TitleLocale::JaJp.host_brackets(), (" (", ")"));
        assert_eq!(TitleLocale::ZhCn.blocked_mark(), "已拦截");
        assert_eq!(TitleLocale::ZhTw.blocked_mark(), "已攔截");
        assert_eq!(TitleLocale::JaJp.blocked_mark(), "ブロック済み");
        assert_eq!(TitleLocale::EnUs.blocked_mark(), "Blocked");
    }
}
