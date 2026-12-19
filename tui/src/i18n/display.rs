//! 界面语言能不能在当前控制台上显示（Linux 纯文字控制台，见 `term::vt`）。
//!
//! 判定：把这个语种界面上会出现的全部 `tui.json` 文案（缺的键按回落链取 zh-CN）里用到的
//! 「文字字符」（字母、数字，含泰文、孟加拉文的元音符号这类附在字母上的记号）逐个和当前
//! 字体比；有一个画不了，这个会话就改用 [`FALLBACK_LOCALE`]，并记下原来的语种，界面顶部
//! 用英文说明（`ui::vt_notice`）。标点、箭头、框线这类符号不算：出帧前会逐格换成 ASCII
//! （`ui::vt_cells`）。ASCII 不用比。不按语种、发行版特判，只看字体实际覆盖。
//!
//! 只有终端客户端打开检查（[`enable`]）后才生效；宿主、单测、不是 VT 时语言照旧。
//!
//! 已经退到英文的会话再设一次英文（如 `set_locale(current_locale())`）：按原来的语种重判
//! （[`decide`]），回退来源和顶部提示都保留。代价：退到英文后宿主再明确切成英文，提示也还在（这里
//! 分不出「重设当前」和「切成英文」）；切到别的语种时照常重判。

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use super::bundles;
use super::DEFAULT_LOCALE;
use crate::term::vt;

/// 显示不了时改用的语种（文字只用 ASCII）。
pub const FALLBACK_LOCALE: &str = "en-US";
/// 要检查的命名空间：终端版自己的文案。
const CHECKED_NAMESPACE: &str = "tui";
/// 没有降级。
const NONE: usize = usize::MAX;

static ENABLED: AtomicBool = AtomicBool::new(false);
/// 本会话因为显示不了而没用上的语种（`bundles` 里的序号）。
static FELL_BACK_FROM: AtomicUsize = AtomicUsize::new(NONE);

/// 打开检查（终端客户端进界面前调）。
pub(super) fn enable() {
    ENABLED.store(true, Ordering::Relaxed);
}

/// 要用 `locale` 时实际用哪个：检查关着、不是 VT、字体画得了都原样返回；画不了返回
/// [`FALLBACK_LOCALE`] 并记下没用上的语种（规则见 [`decide`]）。
pub(super) fn displayed(locale: &'static str) -> &'static str {
    if !ENABLED.load(Ordering::Relaxed) {
        return locale;
    }
    let Some(font) = vt::font() else {
        return locale;
    };
    let (choice, from) = decide(
        locale,
        fell_back_from(),
        |c| font.covers(c),
        effective_texts,
    );
    let index = from.and_then(bundles::locale_index);
    FELL_BACK_FROM.store(index.unwrap_or(NONE), Ordering::Relaxed);
    choice
}

/// 一次设语言的判定（纯函数）：返回（实际用的语种，因字体画不了而没用上的语种）。
/// `previous` 是这次之前的回退来源。已经回退、又要设 [`FALLBACK_LOCALE`] 时，按原来的语种
/// 重判：字体整个进程不变，结果仍是英文，来源保留；要别的语种就按那个语种判。
pub fn decide<T: AsRef<str>>(
    locale: &'static str,
    previous: Option<&'static str>,
    covers: impl Fn(char) -> bool,
    texts_of: impl Fn(&str) -> Vec<T>,
) -> (&'static str, Option<&'static str>) {
    let requested = match previous {
        Some(from) if locale == FALLBACK_LOCALE => from,
        _ => locale,
    };
    let choice = choose(requested, covers, texts_of);
    (choice, (choice != requested).then_some(requested))
}

/// 本会话因为控制台字体画不了而没用上的语种；没有降级时为 `None`。
pub fn fell_back_from() -> Option<&'static str> {
    match FELL_BACK_FROM.load(Ordering::Relaxed) {
        NONE => None,
        index => Some(bundles::locale_tag(index)),
    }
}

/// 判定本体（纯函数，查覆盖、取文案的口都可注入）。
pub fn choose<T: AsRef<str>>(
    locale: &str,
    covers: impl Fn(char) -> bool,
    texts_of: impl Fn(&str) -> Vec<T>,
) -> &str {
    if locale == FALLBACK_LOCALE {
        return locale;
    }
    let texts = texts_of(locale);
    let ok = texts
        .iter()
        .all(|text| script_chars(text.as_ref()).all(&covers));
    if ok {
        locale
    } else {
        FALLBACK_LOCALE
    }
}

/// 一段文案里要字体真有字形的字符：非 ASCII 的字母、数字和附在字母上的记号。
pub fn script_chars(text: &str) -> impl Iterator<Item = char> + '_ {
    text.chars().filter(|c| is_script_char(*c))
}

/// 字母、数字（`is_alphabetic` 已含泰文、孟加拉文的元音符号），以及组合记号：
/// 这些换不成 ASCII，画不了就读不懂。
pub fn is_script_char(c: char) -> bool {
    !c.is_ascii() && (c.is_alphabetic() || c.is_numeric() || is_combining_mark(c))
}

/// 不算字母、但读文字离不了的组合记号：通用变音符号、阿拉伯文元音和符号、泰文元音与声调
/// （印度系文字的元音符号多数已算字母）。
fn is_combining_mark(c: char) -> bool {
    const COMBINING: [std::ops::RangeInclusive<char>; 4] = [
        '\u{0300}'..='\u{036F}',
        '\u{0610}'..='\u{061A}',
        '\u{064B}'..='\u{065F}',
        '\u{0E31}'..='\u{0E4E}',
    ];
    COMBINING.iter().any(|range| range.contains(&c))
}

/// 这个语种界面上实际出现的 `tui` 文案：自己的表，加上自己缺、按回落链从 zh-CN 取的键。
fn effective_texts(locale: &str) -> Vec<&'static str> {
    let own = bundles::locale_index(locale).and_then(|i| bundles::table(i, CHECKED_NAMESPACE));
    let base =
        bundles::locale_index(DEFAULT_LOCALE).and_then(|i| bundles::table(i, CHECKED_NAMESPACE));
    let mut out: Vec<&'static str> = own
        .map(|t| t.values().map(String::as_str).collect())
        .unwrap_or_default();
    if let Some(base) = base {
        let missing = base
            .iter()
            .filter(|(key, _)| own.is_none_or(|t| !t.contains_key(*key)));
        out.extend(missing.map(|(_, text)| text.as_str()));
    }
    out
}

/// 单测用：给定字体，某语种的判定结果（走真实语言包）。
#[cfg(test)]
pub fn choose_for(locale: &'static str, font: &vt::FontCoverage) -> &'static str {
    choose(locale, |c| font.covers(c), effective_texts)
}

#[cfg(test)]
#[path = "display_tests.rs"]
mod tests;
