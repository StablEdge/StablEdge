//! 夹具宏展开：`$def` 引用片段、`$repeat` 重复字符串、`$concat` 拼字符串或数组、`$merge` 浅合并对象、
//! `$range` 按下标生成数组（字符串里的 `{i}` 换成下标，`{"$i": k}` 换成 i + k）。
//! TS 侧（fixtures.parity.test.ts）按同一套规则展开。

use serde_json::{Map, Value};

const INDEX_MARK: &str = "{i}";
const INDEX_KEY: &str = "$i";

/// `$range` 的单项：先换下标，再展开里面的宏。
fn substitute(value: &Value, index: i64) -> Value {
    match value {
        Value::String(raw) => Value::from(raw.replace(INDEX_MARK, &index.to_string())),
        Value::Array(items) => Value::Array(items.iter().map(|v| substitute(v, index)).collect()),
        Value::Object(map) => match map.get(INDEX_KEY).and_then(Value::as_i64) {
            Some(shift) if map.len() == 1 => Value::from(index + shift),
            _ => Value::Object(
                map.iter()
                    .map(|(k, v)| (k.clone(), substitute(v, index)))
                    .collect(),
            ),
        },
        other => other.clone(),
    }
}

fn concat(items: Vec<Value>) -> Value {
    if items.iter().all(Value::is_string) {
        return Value::from(items.iter().filter_map(Value::as_str).collect::<String>());
    }
    let mut flat = Vec::new();
    for item in items {
        match item {
            Value::Array(inner) => flat.extend(inner),
            other => flat.push(other),
        }
    }
    Value::Array(flat)
}

fn expand_macro(name: &str, arg: &Value, defs: &Map<String, Value>) -> Option<Value> {
    let parts = || -> Vec<Value> {
        let items = arg.as_array().into_iter().flatten();
        items.map(|item| expand(item, defs)).collect()
    };
    let out = match name {
        "$def" => {
            let key = arg.as_str().unwrap_or_default();
            let found = defs.get(key).unwrap_or_else(|| panic!("unknown def {key}"));
            expand(found, defs)
        }
        "$repeat" => {
            let unit = arg.get(0).and_then(Value::as_str).unwrap_or_default();
            let count = arg.get(1).and_then(Value::as_u64).unwrap_or_default();
            Value::from(unit.repeat(usize::try_from(count).unwrap_or_default()))
        }
        "$concat" => concat(parts()),
        "$merge" => {
            let mut merged = Map::new();
            for item in parts() {
                merged.extend(item.as_object().cloned().unwrap_or_default());
            }
            Value::Object(merged)
        }
        "$range" => {
            let start = arg.get("start").and_then(Value::as_i64).unwrap_or_default();
            let count = arg.get("count").and_then(Value::as_i64).unwrap_or_default();
            let item = arg.get("item").cloned().unwrap_or(Value::Null);
            let items = (start..start + count).map(|i| expand(&substitute(&item, i), defs));
            Value::Array(items.collect())
        }
        _ => return None,
    };
    Some(out)
}

/// 展开 `value` 里的全部宏。
pub fn expand(value: &Value, defs: &Map<String, Value>) -> Value {
    match value {
        Value::Array(items) => Value::Array(items.iter().map(|item| expand(item, defs)).collect()),
        Value::Object(map) => {
            if let (1, Some((name, arg))) = (map.len(), map.iter().next()) {
                if let Some(out) = expand_macro(name, arg, defs) {
                    return out;
                }
            }
            let fields = map.iter().map(|(k, v)| (k.clone(), expand(v, defs)));
            Value::Object(fields.collect())
        }
        other => other.clone(),
    }
}
