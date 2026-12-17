//! 从工具入参（JSON 字符串，可能仍在流式拼接中）里取字段：
//! tool-activity/toolInputJson.ts `extractJsonString`、chatCards/ToolCallCards.tsx `extractJsonNumber`。
//!
//! 正则照 JS 语义改写：JS 的 `.` 不匹配四种行终止符、`\d` / `\s` 只认 ASCII 数字 / JS 空白，
//! Rust 的 `.` 只排除 `\n`、`\d` 认全部 Unicode 数字，所以写成显式字符类。

use regex::Regex;
use serde_json::Value;

use super::budget::{js_number_parse, js_trim, JS_SPACE_CLASS};

/// JS 正则 `.`：除 `\n` `\r` U+2028 U+2029 以外的任意字符。
pub const JS_DOT_CLASS: &str = r"[^\n\r\x{2028}\x{2029}]";

/// `"key"\s*:\s*"((?:[^"\\]|\\.)*)"`：未闭合的 JSON 里取第一个同名字符串字段的原文。
fn string_field_re(key: &str) -> Option<Regex> {
    let pattern = format!(
        r#""{key}"{s}*:{s}*"((?:[^"\\]|\\{dot})*)""#,
        key = regex::escape(key),
        s = JS_SPACE_CLASS,
        dot = JS_DOT_CLASS
    );
    Regex::new(&pattern).ok()
}

/// toolInputJson.ts `extractJsonString`：先整段 `JSON.parse` 取（是字符串才算），取不到再用正则兜底，
/// 兜底的原文按 JSON 字符串解码，解不开用原文；都去首尾空白。
///
/// 与 JS 的差异：`\ud800` 这类孤立代理项转义 JS 能解出半个字符，Rust 字符串装不下、serde_json 拒绝，
/// 这时整段解析失败走正则、正则原文也解不开，返回未解码的原文（夹具说明里登记）。
pub fn extract_json_string(input: &str, key: &str) -> String {
    if input.is_empty() {
        return String::new();
    }
    if let Ok(parsed) = serde_json::from_str::<Value>(input) {
        if let Some(text) = parsed.get(key).and_then(Value::as_str) {
            return js_trim(text).to_owned();
        }
    }
    let found = string_field_re(key).and_then(|re| {
        re.captures(input)
            .and_then(|caps| caps.get(1))
            .map(|m| m.as_str().to_owned())
    });
    let Some(found) = found else {
        return String::new();
    };
    match serde_json::from_str::<String>(&format!("\"{found}\"")) {
        Ok(decoded) => js_trim(&decoded).to_owned(),
        Err(_) => js_trim(&found).to_owned(),
    }
}

/// ToolCallCards.tsx `extractJsonNumber`：`"key"\s*:\s*(\d+)` 的第一处，按 `Number()` 取值。
pub fn extract_json_number(input: &str, key: &str) -> Option<f64> {
    if input.is_empty() {
        return None;
    }
    let pattern = format!(
        r#""{key}"{s}*:{s}*([0-9]+)"#,
        key = regex::escape(key),
        s = JS_SPACE_CLASS
    );
    let re = Regex::new(&pattern).ok()?;
    let digits = re.captures(input)?.get(1)?;
    Some(js_number_parse(digits.as_str()))
}
