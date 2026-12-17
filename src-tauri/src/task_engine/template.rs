//! 变量引用与取值转字符串（移植 `inputResolver.ts` 的 `resolveTemplateValue` / `resolveConfigString`
//! / `stringifyResolvedValue`）。
//!
//! - 整段就是一个 `{{节点.端口}}`：取原值，保留类型；
//! - 字符串里嵌着引用：每个引用转成字符串再拼；
//! - 引用的节点没跑完或端口没值（`null` 算有值）：节点失败（`hostRun.varUnavailable`）。
//!
//! 转字符串口径同 JS：`null` / 缺值 → 空串，字符串原样，数字按 JS 写法（整数不带 `.0`），其余是
//! 2 空格缩进的 JSON。

use std::sync::LazyLock;

use regex::{Captures, Regex};
use serde_json::{Number, Value};

use super::registry::FlowOutputs;
use super::text::{keys, params, RunText};

/// 模板里出现引用的标志。
const REF_OPEN: &str = "{{";
/// 嵌在字符串里的引用（同 `VAR_REF_RE`）。
static VAR_REF: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\{\{([^.\s}]+)\.([^}\s]+)\}\}").expect("VAR_REF pattern is valid")
});
/// 整段只有一个引用。
static EXACT_REF: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\{\{([^.\s}]+)\.([^}\s]+)\}\}$").expect("EXACT_REF pattern is valid")
});

/// JS 能精确表示的最大整数（`Number.MAX_SAFE_INTEGER`）。
const JS_MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

fn referenced(caps: &Captures<'_>, outputs: &FlowOutputs) -> Result<Value, RunText> {
    let (node, port) = (&caps[1], &caps[2]);
    outputs
        .get(node)
        .and_then(|out| out.get(port))
        .cloned()
        .ok_or_else(|| {
            RunText::new(keys::VAR_UNAVAILABLE).with(params::REF, format!("{{{{{node}.{port}}}}}"))
        })
}

/// 解析一段配置：整段引用保留类型，嵌入引用拼成字符串，没有引用原样返回字符串。
pub(crate) fn resolve_value(raw: &str, outputs: &FlowOutputs) -> Result<Value, RunText> {
    if !raw.contains(REF_OPEN) {
        return Ok(Value::String(raw.to_string()));
    }
    if let Some(caps) = EXACT_REF.captures(raw) {
        return referenced(&caps, outputs);
    }
    let mut text = String::with_capacity(raw.len());
    let mut last = 0;
    for caps in VAR_REF.captures_iter(raw) {
        let whole = caps.get(0).map_or(0..0, |m| m.range());
        text.push_str(&raw[last..whole.start]);
        text.push_str(&stringify(Some(&referenced(&caps, outputs)?)));
        last = whole.end;
    }
    text.push_str(&raw[last..]);
    Ok(Value::String(text))
}

/// 解析一段配置并转成字符串（同 `resolveConfigString`）。
pub(crate) fn resolve_string(raw: &str, outputs: &FlowOutputs) -> Result<String, RunText> {
    resolve_value(raw, outputs).map(|value| stringify(Some(&value)))
}

/// 数字转值：整数值的浮点数按整数存（JS 里 `5` 和 `5.0` 是同一个数，落盘写 `5`）。
pub(crate) fn js_number_value(n: f64) -> Value {
    if n.fract() == 0.0 && n.abs() <= JS_MAX_SAFE_INTEGER {
        Value::Number(Number::from(n as i64))
    } else {
        Number::from_f64(n).map_or(Value::Null, Value::Number)
    }
}

/// 把值里的整数值浮点数统一成整数（JSON 写法与 JS 一致）。
pub(crate) fn normalize(value: &Value) -> Value {
    match value {
        Value::Number(n) if n.is_f64() => n.as_f64().map_or(Value::Null, js_number_value),
        Value::Array(items) => Value::Array(items.iter().map(normalize).collect()),
        Value::Object(map) => {
            Value::Object(map.iter().map(|(k, v)| (k.clone(), normalize(v))).collect())
        }
        other => other.clone(),
    }
}

/// 取值转字符串（同 `stringifyResolvedValue`）；`None` 表示 JS 的 `undefined`。
pub(crate) fn stringify(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(other) => match normalize(other) {
            Value::Number(n) => n.to_string(),
            v => serde_json::to_string_pretty(&v).unwrap_or_default(),
        },
    }
}

/// 紧凑 JSON（同 `JSON.stringify(v)`）；`None` 没有 JSON 形式。
pub(crate) fn compact_json(value: Option<&Value>) -> Option<String> {
    value.and_then(|v| serde_json::to_string(&normalize(v)).ok())
}

#[cfg(test)]
#[path = "template_tests.rs"]
mod tests;
