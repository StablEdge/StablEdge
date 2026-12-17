//! 条件判断（移植 `runners/condition.ts`）：condition 节点与 loop 节点的跳出条件共用。
//!
//! 左值为空时用兜底值（condition 是 `data` 输入，loop 是本轮子图的结果）；两侧都先解析变量引用。
//! 相等、包含、数值比较的口径同 JS：数值用 `Number()` 换算，换不成有限数的比较一律不成立。

use serde_json::Value;

use super::registry::FlowOutputs;
use super::template::{compact_json, resolve_value, stringify};
use super::text::RunText;
use crate::commands::task_storage::types::{
    ConditionClause, ConditionLogicalOperator, ConditionOperator,
};

/// JS 十六进制 / 八进制 / 二进制数字前缀与进制。
const RADIX_PREFIXES: &[(&str, u32)] = &[("0x", 16), ("0o", 8), ("0b", 2)];
/// JS `Number()` 认的无穷写法（比较时都不是有限数）。
const JS_INFINITY: &str = "Infinity";

fn is_empty(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => true,
        Some(Value::String(s)) => s.is_empty(),
        Some(Value::Array(items)) => items.is_empty(),
        Some(Value::Object(map)) => map.is_empty(),
        _ => false,
    }
}

fn is_object(value: Option<&Value>) -> bool {
    matches!(value, Some(Value::Array(_) | Value::Object(_)))
}

fn equal(left: Option<&Value>, right: Option<&Value>) -> bool {
    if is_object(left) {
        return compact_json(left) == compact_json(right);
    }
    stringify(left) == stringify(right)
}

fn contains(left: Option<&Value>, right: Option<&Value>) -> bool {
    match left {
        Some(Value::Array(items)) => items.iter().any(|item| equal(Some(item), right)),
        Some(Value::Object(map)) => map.contains_key(&stringify(right)),
        _ => stringify(left).contains(&stringify(right)),
    }
}

/// 字符串按 JS `Number()` 换算。
fn js_number_of_str(raw: &str) -> f64 {
    let text = raw.trim();
    if text.is_empty() {
        return 0.0;
    }
    let lower = text.to_ascii_lowercase();
    for (prefix, radix) in RADIX_PREFIXES {
        if let Some(digits) = lower.strip_prefix(prefix) {
            return u64::from_str_radix(digits, *radix).map_or(f64::NAN, |v| v as f64);
        }
    }
    let unsigned = text.trim_start_matches(['+', '-']);
    if unsigned == JS_INFINITY {
        return f64::INFINITY;
    }
    // Rust 还认 `inf` / `nan` 之类，JS 不认：只放行数字、小数点、指数与正负号。
    let numeric = text
        .chars()
        .all(|c| c.is_ascii_digit() || matches!(c, '.' | 'e' | 'E' | '+' | '-'));
    if !numeric {
        return f64::NAN;
    }
    text.parse::<f64>().unwrap_or(f64::NAN)
}

/// 值按 JS `Number()` 换算（数组按 `String(arr)` 的口径：空数组是 0，单元素看元素）。
fn js_number(value: Option<&Value>) -> f64 {
    match value {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => js_number_of_str(s),
        Some(Value::Array(items)) => match items.as_slice() {
            [] => 0.0,
            // `String([true])` 是 "true"，换不成数。
            [Value::Bool(_)] => f64::NAN,
            [only] => js_number(Some(only)),
            _ => f64::NAN,
        },
        Some(Value::Object(_)) => f64::NAN,
    }
}

fn compare(operator: ConditionOperator, left: f64, right: f64) -> bool {
    if !left.is_finite() || !right.is_finite() {
        return false;
    }
    match operator {
        ConditionOperator::Eq => left == right,
        ConditionOperator::Ne => left != right,
        ConditionOperator::Gt => left > right,
        ConditionOperator::Lt => left < right,
        ConditionOperator::Ge => left >= right,
        _ => left <= right,
    }
}

/// 一个运算符的结果（同 `evaluateConditionOperator`）。
pub(crate) fn evaluate(operator: ConditionOperator, left: Option<&Value>, right: &Value) -> bool {
    let right = Some(right);
    match operator {
        ConditionOperator::Is => equal(left, right),
        ConditionOperator::IsNot => !equal(left, right),
        ConditionOperator::Contains => contains(left, right),
        ConditionOperator::NotContains => !contains(left, right),
        ConditionOperator::StartsWith => stringify(left).starts_with(&stringify(right)),
        ConditionOperator::EndsWith => stringify(left).ends_with(&stringify(right)),
        ConditionOperator::Empty => is_empty(left),
        ConditionOperator::NotEmpty => !is_empty(left),
        ConditionOperator::Eq
        | ConditionOperator::Ne
        | ConditionOperator::Gt
        | ConditionOperator::Lt
        | ConditionOperator::Ge
        | ConditionOperator::Le => compare(operator, js_number(left), js_number(right)),
    }
}

fn clause_matches(
    clause: &ConditionClause,
    fallback: Option<&Value>,
    outputs: &FlowOutputs,
) -> Result<bool, RunText> {
    let left = if clause.left.trim().is_empty() {
        fallback.cloned()
    } else {
        Some(resolve_value(&clause.left, outputs)?)
    };
    let right = resolve_value(&clause.right, outputs)?;
    Ok(evaluate(clause.operator, left.as_ref(), &right))
}

/// 一组条件：`and` 全成立、`or` 任一成立（短路，没算到的条件里的引用不检查）；空组 → 成立。
pub(crate) fn clauses_match(
    logical: ConditionLogicalOperator,
    clauses: &[ConditionClause],
    fallback: Option<&Value>,
    outputs: &FlowOutputs,
) -> Result<bool, RunText> {
    if clauses.is_empty() {
        return Ok(true);
    }
    let any = matches!(logical, ConditionLogicalOperator::Or);
    for clause in clauses {
        if clause_matches(clause, fallback, outputs)? == any {
            return Ok(any);
        }
    }
    Ok(!any)
}

#[cfg(test)]
#[path = "condition_tests.rs"]
mod tests;
