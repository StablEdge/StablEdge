//! 界面语言能否显示的判定（`i18n::display`）。

use super::*;
use crate::term::vt::{FontCoverage, UniPair};

/// 由一组字符建字体覆盖。
fn font_of(chars: impl IntoIterator<Item = char>) -> FontCoverage {
    let pairs: Vec<UniPair> = chars
        .into_iter()
        .filter_map(|c| u16::try_from(u32::from(c)).ok())
        .map(|unicode| UniPair {
            unicode,
            _fontpos: 0,
        })
        .collect();
    FontCoverage::from_pairs(&pairs)
}

/// 注入的文案表：固定返回这几段。
fn texts(list: &'static [&'static str]) -> impl Fn(&str) -> Vec<&'static str> {
    move |_| list.to_vec()
}

const RUSSIAN: &[&str] = &["Готово → ✓", "Отмена…"];
/// “ไม่ใช่”：含声调符号 U+0E48。
const THAI: &[&str] = &["ไม\u{0E48}ใช\u{0E48}"];

#[test]
fn fallback_locale_is_always_kept() {
    let ascii = FontCoverage::ascii_only();
    assert_eq!(
        choose(FALLBACK_LOCALE, |c| ascii.covers(c), texts(THAI)),
        FALLBACK_LOCALE
    );
}

#[test]
fn missing_letter_falls_back_to_english() {
    let ascii = FontCoverage::ascii_only();
    assert_eq!(
        choose("ru-RU", |c| ascii.covers(c), texts(RUSSIAN)),
        FALLBACK_LOCALE
    );
    // 少一个字母也不行。
    let partial = font_of("Готов".chars());
    assert_eq!(
        choose("ru-RU", |c| partial.covers(c), texts(RUSSIAN)),
        FALLBACK_LOCALE
    );
}

#[test]
fn symbols_do_not_block_a_language() {
    // 字母全有，→ ✓ … 没有：符号出帧前会换成 ASCII，语言照常用。
    let cyrillic = font_of("ГотовОмена".chars());
    assert!(!cyrillic.covers('→') && !cyrillic.covers('✓'));
    assert_eq!(
        choose("ru-RU", |c| cyrillic.covers(c), texts(RUSSIAN)),
        "ru-RU"
    );
}

#[test]
fn combining_marks_count_as_script() {
    // 泰文声调符号（U+0E48）不是字母，但画不了就读不懂。
    assert!(is_script_char('\u{0E48}'));
    assert!(is_script_char('ย') && is_script_char('中') && is_script_char('é'));
    assert!(!is_script_char('a') && !is_script_char('→') && !is_script_char('…'));
    let without_tone = font_of("ไมใช".chars());
    assert_eq!(
        choose("th-TH", |c| without_tone.covers(c), texts(THAI)),
        FALLBACK_LOCALE
    );
    let with_tone = font_of("ไมใช\u{0E48}".chars());
    assert_eq!(
        choose("th-TH", |c| with_tone.covers(c), texts(THAI)),
        "th-TH"
    );
}

#[test]
fn real_bundles_need_their_own_letters() {
    // 只有 ASCII：中文界面退英文。
    assert_eq!(
        choose_for("zh-CN", &FontCoverage::ascii_only()),
        FALLBACK_LOCALE
    );
    // 字体正好有俄语界面用到的全部字母：照常用俄语。
    let needed: Vec<char> = effective_texts("ru-RU")
        .iter()
        .flat_map(|t| script_chars(t).collect::<Vec<_>>())
        .collect();
    assert!(!needed.is_empty());
    assert_eq!(choose_for("ru-RU", &font_of(needed)), "ru-RU");
}

#[test]
fn effective_texts_include_fallback_keys() {
    // 缺的键按回落链显示 zh-CN 文案，也要算进去。
    let base = effective_texts(DEFAULT_LOCALE).len();
    for &locale in bundles::supported() {
        assert!(effective_texts(locale).len() >= base, "{locale}");
    }
}

/// 只有 ASCII 的字体按真实语言包判一次（`displayed` 里检查打开、是 VT 时走的就是这条）。
fn decide_ascii(
    locale: &'static str,
    previous: Option<&'static str>,
) -> (&'static str, Option<&'static str>) {
    let ascii = FontCoverage::ascii_only();
    decide(locale, previous, |c| ascii.covers(c), effective_texts)
}

#[test]
fn resetting_current_locale_keeps_fallback_source() {
    // 依次模拟 enable_display_check()（按当前的 zh-CN 判一次）和随后的
    // set_locale(current_locale())（此时 current 已是 en-US）。真走全局量做不了：单测里
    // 造不出 VT 字体（`term::vt::font` 进程内只探一次），改全局回退来源还会和别的单测抢。
    let (current, source) = decide_ascii("zh-CN", None);
    assert_eq!((current, source), (FALLBACK_LOCALE, Some("zh-CN")));
    let again = decide_ascii(current, source);
    assert_eq!(again, (FALLBACK_LOCALE, Some("zh-CN")));
    // 重设多少次都一样。
    assert_eq!(decide_ascii(again.0, again.1), again);
}

#[test]
fn switching_locale_re_decides_from_scratch() {
    // 本来就是英文：没有回退来源。
    assert_eq!(decide_ascii(FALLBACK_LOCALE, None), (FALLBACK_LOCALE, None));
    // 已回退后切到另一个画不了的语种：来源换成新的。
    assert_eq!(
        decide_ascii("ru-RU", Some("zh-CN")),
        (FALLBACK_LOCALE, Some("ru-RU"))
    );
    // 切到画得了的语种：来源清掉。
    let needed: Vec<char> = effective_texts("ru-RU")
        .iter()
        .flat_map(|t| script_chars(t).collect::<Vec<_>>())
        .collect();
    let cyrillic = font_of(needed);
    assert_eq!(
        decide(
            "ru-RU",
            Some("zh-CN"),
            |c| cyrillic.covers(c),
            effective_texts
        ),
        ("ru-RU", None)
    );
}

#[test]
fn disabled_check_keeps_locale() {
    // 单测里没打开检查（也不是 VT）：语言照旧，不记降级。
    assert_eq!(displayed("zh-CN"), "zh-CN");
    assert_eq!(fell_back_from(), None);
}
