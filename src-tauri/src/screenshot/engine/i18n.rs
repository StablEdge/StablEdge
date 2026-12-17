//! 覆盖层文案：直接编进前端同一份 `src/i18n/locales/<lang>/screenshot.json`，不另起一套翻译。
//! 首次用到时解析；找不到的 key 回退 en-US，再回退 key 本身。插值只支持 `{{name}}`。

use std::collections::HashMap;
use std::sync::LazyLock;

/// 回退语言。
const FALLBACK_LOCALE: &str = "en-US";

/// 编进来的语言包：与 `src/i18n/locales/` 下有 `screenshot.json` 的目录一一对应。
const BUNDLES: [(&str, &str); 15] = [
    (
        "ar-EG",
        include_str!("../../../../src/i18n/locales/ar-EG/screenshot.json"),
    ),
    (
        "bn-BD",
        include_str!("../../../../src/i18n/locales/bn-BD/screenshot.json"),
    ),
    (
        "de-DE",
        include_str!("../../../../src/i18n/locales/de-DE/screenshot.json"),
    ),
    (
        "en-US",
        include_str!("../../../../src/i18n/locales/en-US/screenshot.json"),
    ),
    (
        "es-ES",
        include_str!("../../../../src/i18n/locales/es-ES/screenshot.json"),
    ),
    (
        "fr-FR",
        include_str!("../../../../src/i18n/locales/fr-FR/screenshot.json"),
    ),
    (
        "ja-JP",
        include_str!("../../../../src/i18n/locales/ja-JP/screenshot.json"),
    ),
    (
        "ko-KR",
        include_str!("../../../../src/i18n/locales/ko-KR/screenshot.json"),
    ),
    (
        "ms-MY",
        include_str!("../../../../src/i18n/locales/ms-MY/screenshot.json"),
    ),
    (
        "pt-BR",
        include_str!("../../../../src/i18n/locales/pt-BR/screenshot.json"),
    ),
    (
        "ru-RU",
        include_str!("../../../../src/i18n/locales/ru-RU/screenshot.json"),
    ),
    (
        "th-TH",
        include_str!("../../../../src/i18n/locales/th-TH/screenshot.json"),
    ),
    (
        "zh-CN",
        include_str!("../../../../src/i18n/locales/zh-CN/screenshot.json"),
    ),
    (
        "zh-HK",
        include_str!("../../../../src/i18n/locales/zh-HK/screenshot.json"),
    ),
    (
        "zh-TW",
        include_str!("../../../../src/i18n/locales/zh-TW/screenshot.json"),
    ),
];

type Table = HashMap<String, String>;

static TABLES: LazyLock<HashMap<&'static str, Table>> = LazyLock::new(|| {
    BUNDLES
        .iter()
        .map(|(locale, raw)| {
            let table = serde_json::from_str::<Table>(raw).unwrap_or_else(|error| {
                tracing::warn!(locale, %error, "screenshot locale bundle unreadable");
                Table::new()
            });
            (*locale, table)
        })
        .collect()
});

/// 界面语言标签（`ui.locale` 偏好或系统语言，写法不一）→ 编进来的语言包名。
///
/// 先整串匹配（不分大小写）；再按主语言匹配，中文按文字和地区分简繁港台；都不中回退 en-US。
pub(crate) fn resolve_locale(tag: &str) -> &'static str {
    let tag = tag.trim().replace('_', "-");
    if let Some((locale, _)) = BUNDLES
        .iter()
        .find(|(locale, _)| locale.eq_ignore_ascii_case(&tag))
    {
        return locale;
    }
    let lower = tag.to_ascii_lowercase();
    let primary = lower.split('-').next().unwrap_or_default();
    if primary == "zh" {
        let parts: Vec<&str> = lower.split('-').skip(1).collect();
        if parts.iter().any(|part| matches!(*part, "hk" | "mo")) {
            return "zh-HK";
        }
        if parts.iter().any(|part| matches!(*part, "hant" | "tw")) {
            return "zh-TW";
        }
        return "zh-CN";
    }
    BUNDLES
        .iter()
        .map(|(locale, _)| *locale)
        .find(|locale| {
            locale
                .split('-')
                .next()
                .is_some_and(|lang| lang.eq_ignore_ascii_case(primary))
        })
        .unwrap_or(FALLBACK_LOCALE)
}

/// 取一条文案并做 `{{name}}` 插值。
pub(crate) fn text(locale: &str, key: &str, args: &[(&str, String)]) -> String {
    let lookup = |locale: &str| TABLES.get(locale).and_then(|table| table.get(key));
    let template = lookup(locale)
        .or_else(|| lookup(FALLBACK_LOCALE))
        .map_or(key, String::as_str);
    args.iter()
        .fold(template.to_owned(), |text, (name, value)| {
            text.replace(&format!("{{{{{name}}}}}"), value)
        })
}

/// 覆盖层用到的文案 key。
pub(crate) const KEY_HINT_SELECT: &str = "hint.select";
pub(crate) const KEY_SELECTION_SIZE: &str = "selection.size";
pub(crate) const KEY_COMMIT_FAILED: &str = "error.commitFailed";
pub(crate) const KEY_TOOL_RECT: &str = "toolbar.rect";
pub(crate) const KEY_TOOL_ARROW: &str = "toolbar.arrow";
pub(crate) const KEY_TOOL_TEXT: &str = "toolbar.text";
pub(crate) const KEY_TOOL_MOSAIC: &str = "toolbar.mosaic";
pub(crate) const KEY_TOOL_MOSAIC_BOX: &str = "toolbar.mosaicBox";
pub(crate) const KEY_UNDO: &str = "toolbar.undo";
pub(crate) const KEY_CANCEL: &str = "toolbar.cancel";
pub(crate) const KEY_DONE: &str = "toolbar.done";
pub(crate) const KEY_INK_RED: &str = "color.red";
pub(crate) const KEY_INK_YELLOW: &str = "color.yellow";
pub(crate) const KEY_INK_BLUE: &str = "color.blue";
pub(crate) const KEY_INK_GREEN: &str = "color.green";
pub(crate) const KEY_BRUSH_SMALL: &str = "brush.small";
pub(crate) const KEY_BRUSH_MEDIUM: &str = "brush.medium";
pub(crate) const KEY_BRUSH_LARGE: &str = "brush.large";
/// 放大镂信息条（0.4.7 新增）。其余 13 种语言按手写语言包约定另行补译，补齐前回退英文。
pub(crate) const KEY_MAGNIFIER_COPY_HINT: &str = "magnifier.copyHint";
pub(crate) const KEY_MAGNIFIER_COPIED: &str = "magnifier.copied";

/// 0.4.6 起每个语言包都有的 key（放大镂那两条补译前只有 zh-CN / en-US，不列在这里）。
#[cfg(test)]
const KEYS_IN_EVERY_BUNDLE: [&str; 18] = [
    KEY_HINT_SELECT,
    KEY_SELECTION_SIZE,
    KEY_COMMIT_FAILED,
    KEY_TOOL_RECT,
    KEY_TOOL_ARROW,
    KEY_TOOL_TEXT,
    KEY_TOOL_MOSAIC,
    KEY_TOOL_MOSAIC_BOX,
    KEY_UNDO,
    KEY_CANCEL,
    KEY_DONE,
    KEY_INK_RED,
    KEY_INK_YELLOW,
    KEY_INK_BLUE,
    KEY_INK_GREEN,
    KEY_BRUSH_SMALL,
    KEY_BRUSH_MEDIUM,
    KEY_BRUSH_LARGE,
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_bundle_has_the_keys_the_overlay_uses() {
        for (locale, _) in BUNDLES {
            let table = TABLES.get(locale).expect("bundle parsed");
            for key in KEYS_IN_EVERY_BUNDLE {
                assert!(table.contains_key(key), "{locale} lacks {key}");
            }
        }
    }

    #[test]
    fn the_baseline_bundles_have_the_magnifier_keys() {
        for locale in ["zh-CN", FALLBACK_LOCALE] {
            let table = TABLES.get(locale).expect("bundle parsed");
            for key in [KEY_MAGNIFIER_COPY_HINT, KEY_MAGNIFIER_COPIED] {
                assert!(table.contains_key(key), "{locale} lacks {key}");
            }
        }
    }

    #[test]
    fn interpolates_and_falls_back() {
        let args = [("width", "640".to_owned()), ("height", "480".to_owned())];
        assert_eq!(text("zh-CN", KEY_SELECTION_SIZE, &args), "640 × 480");
        assert_eq!(text("xx-YY", "no.such.key", &[]), "no.such.key");
    }

    #[test]
    fn resolves_loose_locale_tags() {
        assert_eq!(resolve_locale("zh-CN"), "zh-CN");
        assert_eq!(resolve_locale("zh_Hans_SG"), "zh-CN");
        assert_eq!(resolve_locale("zh-Hant-TW"), "zh-TW");
        assert_eq!(resolve_locale("zh-HK"), "zh-HK");
        assert_eq!(resolve_locale("en-gb"), "en-US");
        assert_eq!(resolve_locale("pt-PT"), "pt-BR");
        assert_eq!(resolve_locale("system"), "en-US");
    }
}
