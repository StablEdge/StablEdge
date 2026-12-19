//! 终端版多语言（`docs/tui/终端版多语言约定.md` §2）。
//!
//! - 语言包和图形版共用目录：`src/i18n/locales/<lang>/tui.json`（扁平键），复用的图形版
//!   命名空间见 `tui/build.rs` 的 `NAMESPACES`。编译期嵌入，首次用到时解析。
//! - 键带命名空间：`t("tui:mode.picker.title")`、`t("chat:mode.focus.label")`；冒号后面整段
//!   当扁平键查。不带冒号的按 `tui` 命名空间。
//! - 缺键回落：当前语言 → zh-CN → 键名本身（不会是空串）；登记了 [`set_missing_key_hook`] 的（宿主）
//!   每个缺的键通知一次，见 `missing.rs`。
//! - 插值 `{{name}}`；参数里有 `count` 时按语言选 `_one` / `_other`（中日韩泰马来不分单复数），
//!   找不到再试 `_other`、不带后缀的键。
//! - 当前语言：宿主 `hello` 的 `ui_locale` 和 `ui_locale_changed` 推送里来（[`set_locale`]）；
//!   在那之前按系统语言环境猜，猜不出用 zh-CN。单测里固定从 zh-CN 起步，不受本机环境影响。
//!
//! 界面字符串不要在静态常量里存成品文字：存键，渲染时再 [`t`]，切换语言下一帧就生效。
//!
//! Linux 纯文字控制台的字体画不了当前语言时，本会话改用英文（[`display`]，终端客户端
//! 调 [`enable_display_check`] 后才生效）。

mod bundles;
pub mod display;
// 客户端（不开 host-i18n）语言包必须全量；宿主子集不跑这条。
#[cfg(all(test, not(feature = "host-i18n")))]
mod full_bundle_tests;
mod missing;
mod system;
#[cfg(test)]
mod tests;

use std::sync::atomic::{AtomicUsize, Ordering};

use crate::flavor::CLI_PARAM;
pub use missing::{set_missing_key_hook, MissingKeyHook};

/// 缺省语言，也是缺键时的回落语言（同前端 `DEFAULT_LOCALE`）。
pub const DEFAULT_LOCALE: &str = "zh-CN";
/// 不带命名空间的键归到这里。
const DEFAULT_NAMESPACE: &str = "tui";
const NS_SEPARATOR: char = ':';
/// 复数参数名与后缀（i18next 写法）。
const COUNT_PARAM: &str = "count";
const SUFFIX_ONE: &str = "_one";
const SUFFIX_OTHER: &str = "_other";
const PLACEHOLDER_OPEN: &str = "{{";
const PLACEHOLDER_CLOSE: &str = "}}";
/// 纯终端命令名占位（调用方不给时自动填，见 [`tf_in`]）。
const CLI_PLACEHOLDER: &str = "{{cli}}";
/// 还没定语言（第一次用时再猜）。
const UNSET: usize = usize::MAX;
/// 带小数的 `count`：选复数形式时按「其他」。
const NON_INTEGER_COUNT: i64 = i64::MAX;

/// 不分单复数的语言前缀（小写）：中、日、韩、泰、马来。
const NO_PLURAL_PREFIXES: [&str; 5] = ["zh", "ja", "ko", "th", "ms"];
/// 0 和 1 都算单数的语言前缀：法、葡（巴西）、孟加拉。
const ZERO_IS_ONE_PREFIXES: [&str; 3] = ["fr", "pt", "bn"];

static CURRENT: AtomicUsize = AtomicUsize::new(UNSET);

/// 取文案；`key` 带命名空间，如 `"tui:focus.title"`。找不到返回键名本身。
pub fn t(key: &str) -> String {
    tf(key, &[])
}

/// 带参数取文案：`{{name}}` 插值；`count` 触发 `_one` / `_other` 选择。
pub fn tf(key: &str, params: &[(&str, &str)]) -> String {
    tf_in(current_locale(), key, params)
}

/// 按指定语言取文案（宿主按自己的界面语言渲染 `message` 时用，不动当前语言）。
/// 文案里出现 `{{cli}}` 而调用方没给时，自动填本形态的纯终端命令名
/// （[`crate::flavor::terminal_cli_name`]），调用点不用逐个传。
pub fn tf_in(locale: &str, key: &str, params: &[(&str, &str)]) -> String {
    let locale = resolve_locale(locale);
    let template = lookup(locale, key, count_of(params)).unwrap_or_else(|| missing::fallback(key));
    let given = params.iter().any(|(name, _)| *name == CLI_PARAM);
    if given || !template.contains(CLI_PLACEHOLDER) {
        return interpolate(&template, params);
    }
    let mut with_cli = params.to_vec();
    with_cli.push((CLI_PARAM, crate::flavor::terminal_cli_name()));
    interpolate(&template, &with_cli)
}

/// 切换当前语言：收到宿主的 `ui_locale` 后调用。认不出的标签按 zh-CN（同图形版）。
pub fn set_locale(tag: &str) {
    let locale = display::displayed(resolve_locale(tag));
    let index = bundles::locale_index(locale).unwrap_or(0);
    CURRENT.store(index, Ordering::Relaxed);
}

/// 打开「当前控制台显示得了这个语言吗」的检查（终端客户端进界面前调一次）；已经定了语言的，
/// 按检查结果重定一次。
pub fn enable_display_check() {
    display::enable();
    set_locale(current_locale());
}

/// 当前语言（已映射到 15 种支持语言之一）。还没设过时按系统语言环境猜一次。
pub fn current_locale() -> &'static str {
    let index = CURRENT.load(Ordering::Relaxed);
    if index != UNSET {
        return bundles::locale_tag(index);
    }
    let guessed = display::displayed(initial_locale());
    let index = bundles::locale_index(guessed).unwrap_or(0);
    // 别的线程可能刚 set_locale 过：只在还没定时写入。
    let _ = CURRENT.compare_exchange(UNSET, index, Ordering::Relaxed, Ordering::Relaxed);
    bundles::locale_tag(CURRENT.load(Ordering::Relaxed))
}

#[cfg(not(test))]
fn initial_locale() -> &'static str {
    guess_system_locale().unwrap_or(DEFAULT_LOCALE)
}

/// 单测固定从 zh-CN 起步：断言里的中文不受跑测试的机器语言影响。
#[cfg(test)]
fn initial_locale() -> &'static str {
    DEFAULT_LOCALE
}

/// 按系统语言环境猜（Windows 用户区域，或 `LC_ALL` / `LANG` 等）；猜不出返回 `None`。
pub fn guess_system_locale() -> Option<&'static str> {
    system::raw_tag().and_then(|tag| normalize(&tag))
}

/// 任意 BCP-47 风格标签 → 支持的语言；不认识返回 `None`。
/// 规则同前端 `src/i18n/detectLocale.ts::mapLocaleTag`（前缀匹配，小写比较）。
pub fn normalize(tag: &str) -> Option<&'static str> {
    let lower = tag.trim().replace('_', "-").to_ascii_lowercase();
    if lower.is_empty() {
        return None;
    }
    let exact = bundles::supported()
        .iter()
        .copied()
        .find(|l| l.eq_ignore_ascii_case(&lower));
    if exact.is_some() {
        return exact;
    }
    const PREFIXES: [(&str, &str); 12] = [
        ("ms", "ms-MY"),
        ("th", "th-TH"),
        ("bn", "bn-BD"),
        ("ko", "ko-KR"),
        ("ja", "ja-JP"),
        ("ar", "ar-EG"),
        ("ru", "ru-RU"),
        ("de", "de-DE"),
        ("pt", "pt-BR"),
        ("fr", "fr-FR"),
        ("es", "es-ES"),
        ("en", "en-US"),
    ];
    let by_prefix = PREFIXES
        .iter()
        .find(|(prefix, _)| lower.starts_with(prefix))
        .map(|(_, locale)| *locale);
    if by_prefix.is_some() {
        return by_prefix;
    }
    if lower.starts_with("zh-hk") || lower.starts_with("zh-mo") {
        return Some("zh-HK");
    }
    if lower.starts_with("zh-tw") || lower.starts_with("zh-hant") {
        return Some("zh-TW");
    }
    lower.starts_with("zh").then_some(DEFAULT_LOCALE)
}

/// 支持的界面语言标签（嵌入的语言包清单，zh-CN 在前）：`/lang` 列表、宿主校验 `ui_locale.set` 用。
pub fn supported_locales() -> &'static [&'static str] {
    bundles::supported()
}

/// 同 [`normalize`]，认不出时给缺省语言。
pub fn resolve_locale(tag: &str) -> &'static str {
    normalize(tag).unwrap_or(DEFAULT_LOCALE)
}

/// `count` 参数：整数照用；带小数的数按「其他」（任何语言里都不是单数）。
fn count_of(params: &[(&str, &str)]) -> Option<i64> {
    let (_, value) = params.iter().find(|(name, _)| *name == COUNT_PARAM)?;
    let value = value.trim();
    value
        .parse::<i64>()
        .ok()
        .or_else(|| value.parse::<f64>().ok().map(|_| NON_INTEGER_COUNT))
}

/// `_one` 还是 `_other`。
fn plural_suffix(locale: &str, count: i64) -> &'static str {
    let lower = locale.to_ascii_lowercase();
    if NO_PLURAL_PREFIXES.iter().any(|p| lower.starts_with(p)) {
        return SUFFIX_OTHER;
    }
    let is_one = if ZERO_IS_ONE_PREFIXES.iter().any(|p| lower.starts_with(p)) {
        count == 0 || count == 1
    } else {
        count == 1
    };
    if is_one {
        SUFFIX_ONE
    } else {
        SUFFIX_OTHER
    }
}

fn split_key(key: &str) -> (&str, &str) {
    key.split_once(NS_SEPARATOR)
        .unwrap_or((DEFAULT_NAMESPACE, key))
}

/// 这段文字是不是语言键：`命名空间:键`，命名空间是嵌入的那几个（`tui:`、Me 的 `settings:meCore.` 等）。
pub fn is_key(text: &str) -> bool {
    text.split_once(NS_SEPARATOR)
        .is_some_and(|(ns, _)| bundles::NAMESPACES.contains(&ns))
}

/// 当前语言 → zh-CN，各自先试复数形式再试原键。
fn lookup(locale: &str, key: &str, count: Option<i64>) -> Option<String> {
    lookup_in(bundle_table, locale, key, count)
}

/// 真实语言包：语种 + 命名空间 → 表；没嵌入（文件还不存在）返回 `None`。
fn bundle_table(tag: &str, ns: &str) -> Option<&'static bundles::Table> {
    bundles::table(bundles::locale_index(tag)?, ns)
}

/// [`lookup`] 的本体，查表口可注入：单测用构造出来的语言表测回落链，
/// 不依赖真实语言包里某个键是否已经翻译、哪个语种还没有 tui.json。
fn lookup_in(
    table_of: impl Fn(&str, &str) -> Option<&'static bundles::Table>,
    locale: &str,
    key: &str,
    count: Option<i64>,
) -> Option<String> {
    let (ns, flat) = split_key(key);
    let mut chain = vec![locale];
    if locale != DEFAULT_LOCALE {
        chain.push(DEFAULT_LOCALE);
    }
    chain.into_iter().find_map(|tag| {
        let table = table_of(tag, ns)?;
        let mut candidates = Vec::with_capacity(3);
        if let Some(count) = count {
            candidates.push(format!("{flat}{}", plural_suffix(tag, count)));
            candidates.push(format!("{flat}{SUFFIX_OTHER}"));
        }
        candidates.push(flat.to_owned());
        candidates
            .iter()
            .find_map(|candidate| table.get(candidate.as_str()).cloned())
    })
}

/// 替换 `{{name}}`（两侧空格可有可无）；没给的占位符原样留着。
fn interpolate(template: &str, params: &[(&str, &str)]) -> String {
    if params.is_empty() || !template.contains(PLACEHOLDER_OPEN) {
        return template.to_owned();
    }
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(start) = rest.find(PLACEHOLDER_OPEN) {
        let after = &rest[start + PLACEHOLDER_OPEN.len()..];
        let Some(end) = after.find(PLACEHOLDER_CLOSE) else {
            break;
        };
        out.push_str(&rest[..start]);
        let name = after[..end].trim();
        match params.iter().find(|(n, _)| *n == name) {
            Some((_, value)) => out.push_str(value),
            None => out.push_str(
                &rest[start..start + PLACEHOLDER_OPEN.len() + end + PLACEHOLDER_CLOSE.len()],
            ),
        }
        rest = &after[end + PLACEHOLDER_CLOSE.len()..];
    }
    out.push_str(rest);
    out
}

/// `t!("tui:x")`，或带参数 `t!("tui:x", name = value, count = n)`（值取 `to_string()`）。
#[macro_export]
macro_rules! t {
    ($key:expr $(,)?) => {
        $crate::i18n::t($key)
    };
    ($key:expr, $($name:ident = $value:expr),+ $(,)?) => {
        $crate::i18n::tf($key, &[$((stringify!($name), ($value).to_string().as_str())),+])
    };
}
