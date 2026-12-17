//! 只用 [`tf_in`] 按指定语言断言，不把全局语言切走（别的单测按 zh-CN 断言中文）。

use super::*;

/// 快捷键提示行认「嵌入的命名空间:键」，Me `/models` 的 `settings:meCore.*` 也要取文案，不显示键名。
#[test]
fn is_key_accepts_embedded_namespaces_only() {
    assert!(is_key("tui:common.keys.select"));
    assert!(is_key("settings:meCore.providers.add"));
    assert!(!is_key("Esc"));
    assert!(!is_key("http://127.0.0.1:1"));
    assert!(!is_key("提示:随便写"));
}

/// `{{cli}}` 没给时自动填纯终端命令名，给了以调用方为准（宿主说明框也用这条键，宿主子集里有）。
#[test]
fn cli_placeholder_is_filled_with_the_terminal_command() {
    let key = "tui:bridge.hostLockTerminalHost";
    for locale in supported_locales() {
        let text = tf_in(locale, key, &[]);
        assert!(!text.contains(CLI_PLACEHOLDER), "{locale}: {text}");
        assert!(
            text.contains(crate::flavor::terminal_cli_name()),
            "{locale}: {text}"
        );
    }
    let given = tf_in(DEFAULT_LOCALE, key, &[(CLI_PARAM, "given-name")]);
    assert!(given.contains("given-name"), "{given}");
}

#[test]
fn tags_map_like_the_desktop_app() {
    assert_eq!(normalize("zh-CN"), Some("zh-CN"));
    assert_eq!(normalize("zh_CN"), Some("zh-CN"));
    assert_eq!(normalize("zh-Hans-CN"), Some("zh-CN"));
    assert_eq!(normalize("zh-TW"), Some("zh-TW"));
    assert_eq!(normalize("zh-Hant"), Some("zh-TW"));
    assert_eq!(normalize("zh-HK"), Some("zh-HK"));
    assert_eq!(normalize("zh-MO"), Some("zh-HK"));
    assert_eq!(normalize("en-GB"), Some("en-US"));
    assert_eq!(normalize("EN-us"), Some("en-US"));
    assert_eq!(normalize("pt-PT"), Some("pt-BR"));
    assert_eq!(normalize("ja"), Some("ja-JP"));
    assert_eq!(normalize("it-IT"), None);
    assert_eq!(normalize(""), None);
    assert_eq!(resolve_locale("it-IT"), DEFAULT_LOCALE);
}

#[test]
fn env_values_are_cleaned() {
    assert_eq!(system::clean("zh_CN.UTF-8").as_deref(), Some("zh-CN"));
    assert_eq!(system::clean("en_US@euro").as_deref(), Some("en-US"));
    assert_eq!(system::clean("de_DE:en_US").as_deref(), Some("de-DE"));
    assert_eq!(system::clean("C"), None);
    assert_eq!(system::clean("POSIX"), None);
    assert_eq!(system::clean(""), None);
}

#[test]
fn keys_resolve_per_locale_and_namespace() {
    let zh = tf_in("zh-CN", "tui:mode.picker.title", &[]);
    let en = tf_in("en-US", "tui:mode.picker.title", &[]);
    assert!(!zh.is_empty() && zh != "tui:mode.picker.title");
    assert_ne!(zh, en);
    // 复用的图形版命名空间。
    assert_ne!(
        tf_in("en-US", "chat:mode.plan.label", &[]),
        "chat:mode.plan.label"
    );
}

/// 构造一份常驻的语言表，供 [`lookup_in`] 的注入查表口用。
fn leak_table(pairs: &[(&str, &str)]) -> &'static bundles::Table {
    let table: bundles::Table = pairs
        .iter()
        .map(|(key, text)| ((*key).to_owned(), (*text).to_owned()))
        .collect();
    Box::leak(Box::new(table))
}

#[test]
fn missing_keys_fall_back_to_chinese_then_key() {
    assert_eq!(tf_in("en-US", "tui:no.such.key", &[]), "tui:no.such.key");
    assert_eq!(tf_in("zh-CN", "nosuchns:x.y", &[]), "nosuchns:x.y");

    // 回落链（当前语言 → zh-CN）用构造出来的语言表测，不依赖真实语言包里
    // 某个键是否已经翻译。这里 fr-FR 的表里有 own，缺 picked。
    let zh = leak_table(&[("picked", "会话模式")]);
    let fr = leak_table(&[("own", "Mode de conversation"), ("picked_one", "单数")]);
    let table_of = |tag: &str, ns: &str| -> Option<&'static bundles::Table> {
        match (tag, ns) {
            ("zh-CN", "tui") => Some(zh),
            ("fr-FR", "tui") => Some(fr),
            _ => None,
        }
    };
    // 当前语言缺键 → zh-CN 的文案；不带命名空间的键归 tui。
    assert_eq!(
        lookup_in(table_of, "fr-FR", "tui:picked", None).as_deref(),
        Some("会话模式")
    );
    assert_eq!(
        lookup_in(table_of, "fr-FR", "picked", None).as_deref(),
        Some("会话模式")
    );
    // 当前语言有键就用它，不走回落。
    assert_eq!(
        lookup_in(table_of, "fr-FR", "tui:own", None).as_deref(),
        Some("Mode de conversation")
    );
    // 复数形式按当前语言选（fr 的 0/1 算单数），缺了再回落到 zh-CN。
    assert_eq!(
        lookup_in(table_of, "fr-FR", "tui:picked", Some(1)).as_deref(),
        Some("单数")
    );
    assert_eq!(
        lookup_in(table_of, "fr-FR", "tui:picked", Some(3)).as_deref(),
        Some("会话模式")
    );
    // 当前语言没有这个命名空间的表，也算缺键。
    assert_eq!(lookup_in(table_of, "fr-FR", "chat:picked", None), None);
    // zh-CN 自己也缺键时不再绕，由 `tf_in` 拿键名兜底。
    assert_eq!(lookup_in(table_of, "zh-CN", "tui:own", None), None);
}

#[test]
fn placeholders_are_filled_and_unknown_ones_kept() {
    assert_eq!(
        interpolate("a {{x}} b {{ y }}", &[("x", "1"), ("y", "2")]),
        "a 1 b 2"
    );
    assert_eq!(interpolate("keep {{z}}", &[("x", "1")]), "keep {{z}}");
    assert_eq!(interpolate("open {{x", &[("x", "1")]), "open {{x");
    let text = tf_in("en-US", "tui:mode.already", &[("mode", "Plan")]);
    assert!(text.contains("Plan") && !text.contains("{{"));
}

#[test]
fn count_picks_plural_forms() {
    assert_eq!(plural_suffix("en-US", 1), SUFFIX_ONE);
    assert_eq!(plural_suffix("en-US", 0), SUFFIX_OTHER);
    assert_eq!(plural_suffix("fr-FR", 0), SUFFIX_ONE);
    assert_eq!(plural_suffix("zh-CN", 1), SUFFIX_OTHER);
    assert_eq!(plural_suffix("ja-JP", 1), SUFFIX_OTHER);
    assert_eq!(count_of(&[("count", "1.5")]), Some(NON_INTEGER_COUNT));
    let one = tf_in("en-US", "tui:todo.more", &[("count", "1")]);
    let many = tf_in("en-US", "tui:todo.more", &[("count", "3")]);
    assert!(one.contains('1') && many.contains('3'));
    assert_ne!(one, "tui:todo.more");
}

#[test]
fn macro_forms_match_functions() {
    assert_eq!(
        crate::t!("tui:mode.picker.title"),
        t("tui:mode.picker.title")
    );
    assert_eq!(
        crate::t!("tui:mode.already", mode = "Plan"),
        tf("tui:mode.already", &[("mode", "Plan")])
    );
}

#[test]
fn tests_start_in_chinese() {
    set_locale("zh_CN.UTF-8");
    assert_eq!(current_locale(), "zh-CN");
}
