//! [`super::patch`] 的纯函数部分（不碰网络，单测直接调）：`base` 并发检查、按 `limits` 查范围、
//! 找出真变了的字段并按 section 分组、把 sidecar 的 422 翻成 [`GeneralError::Invalid`]。

use std::collections::BTreeMap;

use serde_json::{Map, Value};

use super::{fields, section_of, GeneralError};

/// 不认识的字段（`detail`）。
pub(super) const UNKNOWN_FIELD: &str = "unknown field";
/// 422 没说清楚哪个字段时的 `field`。
const UNKNOWN_LOCATION: &str = "body";
/// FastAPI 校验错误的字段名：`{detail: [{loc: ["body", 字段], msg}]}`。
const DETAIL: &str = "detail";
const LOC: &str = "loc";
const MSG: &str = "msg";

/// `base` 里每个字段都要和 sidecar 当前值相同，否则 [`GeneralError::Stale`]（带当前整份 `data`）。
pub(super) fn check_base(current: &Value, base: &Map<String, Value>) -> Result<(), GeneralError> {
    let stale = base
        .iter()
        .any(|(field, value)| current.get(field).unwrap_or(&Value::Null) != value);
    if stale {
        return Err(GeneralError::Stale {
            current: current.clone(),
        });
    }
    Ok(())
}

/// sidecar 给了 `limits` 的整数字段：值必须落在 `[min, max]`；不是非负整数的留给 sidecar 的 422。
pub(super) fn check_limits(
    current: &Value,
    changes: &Map<String, Value>,
) -> Result<(), GeneralError> {
    let Some(limits) = current.get(fields::LIMITS).and_then(Value::as_object) else {
        return Ok(());
    };
    for (field, value) in changes {
        let Some((name, _)) = section_of(field) else {
            continue;
        };
        let Some(limit) = limits.get(field) else {
            continue;
        };
        let (Some(min), Some(max)) = (
            limit.get(fields::LIMIT_MIN).and_then(Value::as_u64),
            limit.get(fields::LIMIT_MAX).and_then(Value::as_u64),
        ) else {
            continue;
        };
        let in_range = match (value.as_u64(), value.as_i64()) {
            (Some(number), _) => (min..=max).contains(&number),
            // 负数一定越界（下限都是非负的）。
            (None, Some(_)) => false,
            _ => continue,
        };
        if !in_range {
            return Err(GeneralError::OutOfRange {
                field: name,
                min,
                max,
            });
        }
    }
    Ok(())
}

/// `changes` 里值和当前不同的字段（按 [`super::WRITABLE`] 的静态名）。
pub(super) fn changed_fields(current: &Value, changes: &Map<String, Value>) -> Vec<&'static str> {
    super::WRITABLE
        .iter()
        .map(|(name, _)| *name)
        .filter(|name| {
            changes
                .get(*name)
                .is_some_and(|value| current.get(*name).unwrap_or(&Value::Null) != value)
        })
        .collect()
}

/// 按 section 分组（section 名排序，组内保持 [`super::WRITABLE`] 的顺序）。
pub(super) fn group_by_section(
    changed: &[&'static str],
) -> BTreeMap<&'static str, Vec<&'static str>> {
    let mut groups: BTreeMap<&'static str, Vec<&'static str>> = BTreeMap::new();
    for field in changed {
        if let Some((name, section)) = section_of(field) {
            groups.entry(section).or_default().push(name);
        }
    }
    groups
}

/// sidecar 的 422 → [`GeneralError::Invalid`]：取第一条校验错误的字段和说明。
pub(super) fn from_unprocessable(body: &Value) -> GeneralError {
    let first = body
        .get(DETAIL)
        .and_then(Value::as_array)
        .and_then(|list| list.first());
    let field = first
        .and_then(|item| item.get(LOC))
        .and_then(Value::as_array)
        .and_then(|loc| loc.last())
        .and_then(Value::as_str)
        .unwrap_or(UNKNOWN_LOCATION)
        .to_owned();
    let detail = first
        .and_then(|item| item.get(MSG))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    GeneralError::Invalid { field, detail }
}
