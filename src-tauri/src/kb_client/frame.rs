//! 手机帧 body 的解析，语义照抄前端：`str()` 不是字符串的一律当 `""`；数字字段
//! `null` 或缺省取默认值，否则必须是 `Number.isInteger` 意义上的整数（`2.0` 也算）。

use super::constants::{DEFAULT_PAGE_SIZE, FIRST_PAGE, MAX_PAGE_SIZE};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer};
use serde_json::Value;

/// JS `Number.MAX_SAFE_INTEGER`；更大的数在 JS 里已不精确，这里按不合法处理。
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

/// 帧 body 不是对象或字段类型不对时，按全部缺省处理（再由各帧的校验回 `bad_request`）。
pub(crate) fn parse<T: DeserializeOwned + Default>(body: &Value) -> T {
    T::deserialize(body).unwrap_or_default()
}

/// `deserialize_with`：字符串原样，其余当 `""`（前端 `str()`）。
pub(crate) fn text<'de, D: Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    Ok(match Value::deserialize(deserializer)? {
        Value::String(text) => text,
        _ => String::new(),
    })
}

fn js_integer(value: &Value) -> Option<i64> {
    if let Some(number) = value.as_i64() {
        return Some(number);
    }
    let number = value.as_f64()?;
    let integral = number.is_finite() && number.fract() == 0.0 && number.abs() <= MAX_SAFE_INTEGER;
    integral.then_some(number as i64)
}

/// `value ?? default`，再要求是整数。
pub(crate) fn integer(value: &Option<Value>, default: u64) -> Option<i64> {
    match value {
        None => i64::try_from(default).ok(),
        Some(raw) => js_integer(raw),
    }
}

/// `value ?? default`，再要求是 `>= min` 的整数。
pub(crate) fn integer_at_least(value: &Option<Value>, default: u64, min: u64) -> Option<u64> {
    integer(value, default)
        .and_then(|number| u64::try_from(number).ok())
        .filter(|number| *number >= min)
}

/// 前端 `paging()`：`page >= 1`，`page_size` 1～100，缺省 1 / 50。
pub(crate) fn paging(page: &Option<Value>, page_size: &Option<Value>) -> Option<(u64, u64)> {
    let page = integer_at_least(page, FIRST_PAGE, FIRST_PAGE)?;
    let size = integer_at_least(page_size, DEFAULT_PAGE_SIZE, FIRST_PAGE)?;
    (size <= MAX_PAGE_SIZE).then_some((page, size))
}

// ── 只读帧的 body ──

#[derive(Default, Deserialize)]
pub(crate) struct ListFrame {
    #[serde(default, deserialize_with = "text")]
    pub(crate) parent_uuid: String,
    #[serde(default)]
    pub(crate) page: Option<Value>,
    #[serde(default)]
    pub(crate) page_size: Option<Value>,
}

#[derive(Default, Deserialize)]
pub(crate) struct TextKbFrame {
    #[serde(default, deserialize_with = "text")]
    pub(crate) entry_uuid: String,
}

#[derive(Default, Deserialize)]
pub(crate) struct DocsFrame {
    #[serde(default, deserialize_with = "text")]
    pub(crate) kb_uuid: String,
    #[serde(default, deserialize_with = "text")]
    pub(crate) entry_uuid: String,
    #[serde(default)]
    pub(crate) page: Option<Value>,
    #[serde(default)]
    pub(crate) page_size: Option<Value>,
}

#[derive(Default, Deserialize)]
pub(crate) struct DocFrame {
    #[serde(default, deserialize_with = "text")]
    pub(crate) object_uuid: String,
    #[serde(default)]
    pub(crate) offset: Option<Value>,
}

#[derive(Default, Deserialize)]
pub(crate) struct SearchFrame {
    #[serde(default, deserialize_with = "text")]
    pub(crate) query: String,
    #[serde(default, deserialize_with = "text")]
    pub(crate) entry_uuid: String,
    #[serde(default, deserialize_with = "text")]
    pub(crate) kb_uuid: String,
    #[serde(default)]
    pub(crate) page: Option<Value>,
}

#[derive(Default, Deserialize)]
pub(crate) struct FindFrame {
    #[serde(default, deserialize_with = "text")]
    pub(crate) query: String,
    #[serde(default, deserialize_with = "text")]
    pub(crate) parent_uuid: String,
    #[serde(default)]
    pub(crate) page: Option<Value>,
    #[serde(default)]
    pub(crate) page_size: Option<Value>,
}

/// 空串视为没给（前端 `entry || undefined`）。
pub(crate) fn given(value: &str) -> Option<&str> {
    (!value.is_empty()).then_some(value)
}
