//! 文本裁剪与字节预算（snapshot.ts `clip` / `oneLine` / `jsonBytes` / `fitNewest` / `fitInOrder`）。
//!
//! JS 的 `.length` / `slice` 按 UTF-16 码元计，`[...s].length` 按码点计，这里分别照搬。
//! 截前缀落在代理对中间时，JS 会留下半个代理项；Rust 字符串表示不了，停在这个字符之前。

use std::sync::OnceLock;

use regex::Regex;
use serde::Serialize;
use serde_json::Value;

/// JS 正则 `\s` 与 `String.prototype.trim` 认的空白，写成正则字符类（Rust 的 `\s` 多认 U+0085、不认 U+FEFF）。
pub const JS_SPACE_CLASS: &str = r"[\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]";
/// `Number.MAX_SAFE_INTEGER`：超过它的整数值按浮点输出。
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;
/// 截断后补的省略号（snapshot.ts `clip`）。
pub const ELLIPSIS: char = '…';
const JS_INFINITY: &str = "Infinity";
const JS_NAN: &str = "NaN";
const PLUS: &str = "+";
const MINUS: &str = "-";
/// 指数写法里的 `e`（`1e+21`）。
const EXPONENT: &str = "e";
/// `Number()` 认的进制前缀（大小写都认）。
const RADIX_PREFIXES: &[(&str, u32)] = &[("0x", 16), ("0o", 8), ("0b", 2)];
/// `Number.prototype.toString` 用小数写法的区间。
const JS_DECIMAL_MIN: f64 = 1e-6;
const JS_DECIMAL_MAX: f64 = 1e21;

/// JS `StrDecimalLiteral`（不含 Infinity）。
fn decimal_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$")
            .expect("decimal literal pattern is valid")
    })
}

/// 与 [`JS_SPACE_CLASS`] 同一组字符。
pub fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
}

/// `text.trim()`。
pub fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_space)
}

/// `text.trimStart()`。
pub fn js_trim_start(text: &str) -> &str {
    text.trim_start_matches(is_js_space)
}

/// `text.trimEnd()`。
pub fn js_trim_end(text: &str) -> &str {
    text.trim_end_matches(is_js_space)
}

/// `text.length`。
pub fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// `[...text].length`。
pub fn code_points(text: &str) -> usize {
    text.chars().count()
}

/// `text.slice(0, units)`。
pub fn utf16_prefix(text: &str, units: usize) -> &str {
    let mut used = 0;
    for (index, c) in text.char_indices() {
        used += c.len_utf16();
        if used > units {
            return &text[..index];
        }
    }
    text
}

/// `[...text].slice(0, count).join("")`。
pub fn code_point_prefix(text: &str, count: usize) -> &str {
    text.char_indices()
        .nth(count)
        .map_or(text, |(index, _)| &text[..index])
}

/// `[...text].slice(-count).join("")`。
pub fn code_point_suffix(text: &str, count: usize) -> &str {
    let total = code_points(text);
    if total <= count {
        return text;
    }
    text.char_indices()
        .nth(total - count)
        .map_or("", |(index, _)| &text[index..])
}

/// snapshot.ts `clip`：去首尾空白，超过 `limit` 个码元截断并补「…」。
pub fn clip(text: &str, limit: usize) -> String {
    let trimmed = js_trim(text);
    if utf16_len(trimmed) > limit {
        let mut out = utf16_prefix(trimmed, limit).to_owned();
        out.push(ELLIPSIS);
        out
    } else {
        trimmed.to_owned()
    }
}

/// `text.replace(/\s+/g, " ")`。
pub fn collapse_space(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_space = false;
    for c in text.chars() {
        if is_js_space(c) {
            if !in_space {
                out.push(' ');
            }
            in_space = true;
        } else {
            out.push(c);
            in_space = false;
        }
    }
    out
}

/// snapshot.ts `oneLine`：空白压成一个空格再 [`clip`]。
pub fn one_line(text: &str, limit: usize) -> String {
    clip(&collapse_space(text), limit)
}

/// bridgeNotices.ts `clipChars`：去首尾空白，超过 `limit` 个码点时取前 `limit - 1` 个补「…」。
pub fn clip_code_points(text: &str, limit: usize) -> String {
    let trimmed = js_trim(text);
    if code_points(trimmed) <= limit {
        return trimmed.to_owned();
    }
    let mut out = code_point_prefix(trimmed, limit.saturating_sub(1)).to_owned();
    out.push(ELLIPSIS);
    out
}

/// snapshot.ts `jsonBytes`：UTF-8 JSON 的字节数。
pub fn json_bytes<T: Serialize + ?Sized>(value: &T) -> usize {
    serde_json::to_vec(value).map_or(0, |bytes| bytes.len())
}

/// snapshot.ts `fitNewest`：从末尾往前收，放不下就停；返回保留部分的起点。
pub fn fit_newest<T: Serialize>(items: &[T], budget: usize) -> usize {
    let mut used = 0;
    let mut start = items.len();
    for (index, item) in items.iter().enumerate().rev() {
        let size = json_bytes(item) + 1;
        if used + size > budget {
            break;
        }
        used += size;
        start = index;
    }
    start
}

/// snapshot.ts `fitInOrder`：按顺序收、放不下的跳过；`must` 为真的一律保留且先占预算。
pub fn fit_in_order<T>(
    items: Vec<T>,
    budget: usize,
    size: impl Fn(&T) -> usize,
    must: impl Fn(&T) -> bool,
) -> Vec<T> {
    let mut used: usize = items
        .iter()
        .filter(|item| must(item))
        .map(|item| size(item) + 1)
        .sum();
    items
        .into_iter()
        .filter(|item| {
            if must(item) {
                return true;
            }
            let bytes = size(item) + 1;
            if used + bytes > budget {
                return false;
            }
            used += bytes;
            true
        })
        .collect()
}

/// JS 数字的 JSON 写法：整数值写成整数（`1700000000000` 而不是 `1700000000000.0`）。
pub fn js_number(value: Option<f64>) -> Value {
    match value {
        Some(number) if number.fract() == 0.0 && number.abs() <= MAX_SAFE_INTEGER => {
            Value::from(number as i64)
        }
        Some(number) => Value::from(number),
        None => Value::Null,
    }
}

/// JS `Number(text)`：去首尾空白，空串为 0；认 `Infinity`、`0x` / `0o` / `0b` 整数与十进制写法，
/// 其余为 NaN（Rust 的 `parse::<f64>` 多认 `inf` / `nan`，先按 JS 文法校验）。
pub fn js_number_parse(text: &str) -> f64 {
    let text = js_trim(text);
    if text.is_empty() {
        return 0.0;
    }
    if text == JS_INFINITY || text.strip_prefix(PLUS) == Some(JS_INFINITY) {
        return f64::INFINITY;
    }
    if text.strip_prefix(MINUS) == Some(JS_INFINITY) {
        return f64::NEG_INFINITY;
    }
    if let Some((digits, radix)) = radix_digits(text) {
        let parsed = digits.chars().try_fold(0.0, |total: f64, c| {
            let digit = c.to_digit(radix)?;
            Some(total * f64::from(radix) + f64::from(digit))
        });
        return parsed.unwrap_or(f64::NAN);
    }
    if !decimal_re().is_match(text) {
        return f64::NAN;
    }
    text.parse::<f64>().unwrap_or(f64::NAN)
}

/// `0x1F` → (`1F`, 16)；前缀后至少要有一位。
fn radix_digits(text: &str) -> Option<(&str, u32)> {
    RADIX_PREFIXES.iter().find_map(|(prefix, radix)| {
        let head = text.get(..prefix.len())?;
        let digits = &text[prefix.len()..];
        (head.eq_ignore_ascii_case(prefix) && !digits.is_empty()).then_some((digits, *radix))
    })
}

/// JS `String(number)`：[1e-6, 1e21) 内写成小数，之外写成 `1e+21` / `1.5e-7`；整数不带小数点。
pub fn js_number_text(number: f64) -> String {
    if number.is_nan() {
        return JS_NAN.to_owned();
    }
    if number.is_infinite() {
        let sign = if number < 0.0 { MINUS } else { "" };
        return format!("{sign}{JS_INFINITY}");
    }
    let magnitude = number.abs();
    if magnitude == 0.0 || (JS_DECIMAL_MIN..JS_DECIMAL_MAX).contains(&magnitude) {
        // `-0` 也写成 `0`；Rust 的 `{}` 给最短可还原的十进制，与 JS 同一组数字。
        return format!("{}", number + 0.0);
    }
    let text = format!("{number:e}");
    match text.split_once(EXPONENT) {
        Some((mantissa, exponent)) if !exponent.starts_with(MINUS) => {
            format!("{mantissa}{EXPONENT}{PLUS}{exponent}")
        }
        _ => text,
    }
}

/// JSON 数字 → 整数（浮点取整）；不是数字为 `None`。
pub fn js_int(value: &Value) -> Option<i64> {
    value
        .as_i64()
        .or_else(|| value.as_f64().map(|number| number as i64))
}

/// TS `str(value)`：字符串原样，其余按空串。
pub fn str_of(value: Option<&Value>) -> &str {
    value.and_then(Value::as_str).unwrap_or("")
}

/// JS 真值（`Boolean(value)`）。
pub fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Number(number)) => number.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        Some(Value::String(text)) => !text.is_empty(),
        Some(Value::Array(_) | Value::Object(_)) => true,
    }
}
