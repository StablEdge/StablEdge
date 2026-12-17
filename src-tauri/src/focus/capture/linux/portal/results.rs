//! 解读 portal 回来的 `a{sv}` 结果（Request.Response 的 results）。都是纯函数，单测直接造 Value。
//!
//! a{sv} 里的值可能被包在一层或几层 variant 里（`Value::Value`），读之前先剥掉。

use std::collections::HashMap;

use zbus::zvariant::{OwnedValue, Value};

use super::super::PickedKind;

/// ScreenCast 的 SourceType 位：1 显示器、2 窗口。
pub(super) const SOURCE_MONITOR: u32 = 1;
pub(super) const SOURCE_WINDOW: u32 = 2;

pub(super) type Results = HashMap<String, OwnedValue>;

/// `Start` 结果里第一路流（我们只要一路，`multiple=false`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct StartedStream {
    pub node_id: u32,
    /// `source_type`；老的 portal 不给时为空。
    pub kind: Option<PickedKind>,
    pub size: Option<(u32, u32)>,
}

fn peel<'v, 'a>(value: &'v Value<'a>) -> &'v Value<'a> {
    match value {
        Value::Value(inner) => peel(inner),
        other => other,
    }
}

/// 字符串或对象路径（CreateSession 的 `session_handle` 文档写 `s`，有的实现给 `o`）。
pub(super) fn string(value: &Value<'_>) -> Option<String> {
    match peel(value) {
        Value::Str(s) => Some(s.as_str().to_owned()),
        Value::ObjectPath(p) => Some(p.as_str().to_owned()),
        _ => None,
    }
}

fn u32_of(value: &Value<'_>) -> Option<u32> {
    match peel(value) {
        Value::U32(v) => Some(*v),
        _ => None,
    }
}

fn kind_of(source_type: u32) -> Option<PickedKind> {
    match source_type {
        SOURCE_MONITOR => Some(PickedKind::Monitor),
        SOURCE_WINDOW => Some(PickedKind::Window),
        _ => None,
    }
}

/// `size` 是 `(ii)`；非正数当作没给。
fn size_of(value: &Value<'_>) -> Option<(u32, u32)> {
    let Value::Structure(fields) = peel(value) else {
        return None;
    };
    match fields.fields() {
        [w, h] => match (peel(w), peel(h)) {
            (Value::I32(w), Value::I32(h)) => {
                Some((u32::try_from(*w).ok()?, u32::try_from(*h).ok()?))
                    .filter(|(w, h)| *w > 0 && *h > 0)
            }
            _ => None,
        },
        _ => None,
    }
}

/// 某个结果字段（字符串）；空串当作没给。
pub(super) fn string_field(results: &Results, key: &str) -> Option<String> {
    results
        .get(key)
        .and_then(|v| string(v))
        .filter(|s| !s.is_empty())
}

/// `streams`：`a(ua{sv})`，取第一项的 node id、`source_type`、`size`。
pub(super) fn first_stream(results: &Results) -> Option<StartedStream> {
    let Value::Array(streams) = peel(results.get("streams")?) else {
        return None;
    };
    let Value::Structure(entry) = peel(streams.inner().first()?) else {
        return None;
    };
    let [node, props] = entry.fields() else {
        return None;
    };
    let node_id = u32_of(node)?;
    let mut stream = StartedStream {
        node_id,
        kind: None,
        size: None,
    };
    if let Value::Dict(props) = peel(props) {
        for (key, value) in props.iter() {
            match string(key).as_deref() {
                Some("source_type") => stream.kind = u32_of(value).and_then(kind_of),
                Some("size") => stream.size = size_of(value),
                _ => {}
            }
        }
    }
    Some(stream)
}

#[cfg(test)]
mod tests {
    use super::*;
    use zbus::zvariant::StructureBuilder;

    fn results_with(key: &str, value: Value<'_>) -> Results {
        let owned = OwnedValue::try_from(value).expect("value without fds converts");
        HashMap::from([(key.to_owned(), owned)])
    }

    #[test]
    fn reads_restore_token_and_ignores_empty() {
        let results = results_with("restore_token", Value::from("tok-1"));
        assert_eq!(
            string_field(&results, "restore_token").as_deref(),
            Some("tok-1")
        );
        let wrapped = results_with(
            "restore_token",
            Value::Value(Box::new(Value::from("tok-2"))),
        );
        assert_eq!(
            string_field(&wrapped, "restore_token").as_deref(),
            Some("tok-2")
        );
        let empty = results_with("restore_token", Value::from(""));
        assert_eq!(string_field(&empty, "restore_token"), None);
        assert_eq!(string_field(&Results::new(), "restore_token"), None);
    }

    #[test]
    fn source_type_bits_map_to_kinds() {
        assert_eq!(kind_of(SOURCE_MONITOR), Some(PickedKind::Monitor));
        assert_eq!(kind_of(SOURCE_WINDOW), Some(PickedKind::Window));
        assert_eq!(kind_of(4), None);
    }

    #[test]
    fn size_needs_two_positive_ints() {
        let size = StructureBuilder::new()
            .add_field(1920_i32)
            .add_field(1080_i32)
            .build()
            .unwrap();
        assert_eq!(size_of(&Value::Structure(size)), Some((1920, 1080)));
        let zero = StructureBuilder::new()
            .add_field(0_i32)
            .add_field(1080_i32)
            .build()
            .unwrap();
        assert_eq!(size_of(&Value::Structure(zero)), None);
        assert_eq!(size_of(&Value::from(3_u32)), None);
    }

    #[test]
    fn missing_streams_yield_none() {
        assert_eq!(first_stream(&Results::new()), None);
        assert_eq!(
            first_stream(&results_with("streams", Value::from(1_u32))),
            None
        );
    }
}
