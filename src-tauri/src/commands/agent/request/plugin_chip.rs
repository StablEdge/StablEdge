//! 插件包裹说明的请求类型（`SendMessageRequest.plugin_chips`，0.4.6 插件包裹草案 §5）。
//!
//! 正文里只有 `<plugin-chip:["label","pluginId","chipId","ref"]>` 标记；包裹带的 ref 与说明
//! text 走这里，sidecar `api/agent/plugin_chip_references.py` 拼进本轮 head 的 references 键。
//! 宿主只查上限、不截断（截掉一半的说明会误导模型）：pluginId / chipId 为空或任一字段超限的
//! 整条丢掉，超出条数的部分也丢掉，都记 warn（日志不带 text 原文）。上限在
//! `constants::plugin_chips`；字段与 sidecar `reference_contracts.PluginChipItem` 一致，改动时三端同步。

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::commands::agent::constants::plugin_chips as limits;

/// 字段名（只用于告警日志里指出哪一项超限）。
mod field {
    pub const PLUGIN_ID: &str = "plugin_id";
    pub const PLUGIN_NAME: &str = "plugin_name";
    pub const CHIP_ID: &str = "chip_id";
    pub const LABEL: &str = "label";
    pub const REF: &str = "ref";
    pub const TEXT: &str = "text";
}

/// 输入框里的一个插件包裹：身份（插件 + 包裹声明）、显示文字、插件自己的引用值与说明。
#[derive(Clone, Debug, Deserialize, Serialize, Type, PartialEq, Eq)]
pub struct PluginChipNote {
    pub plugin_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin_name: Option<String>,
    pub chip_id: String,
    #[serde(default)]
    pub label: String,
    /// 插件自己的引用值，与正文标记里的 ref 相同。
    #[serde(rename = "ref", default, skip_serializing_if = "Option::is_none")]
    pub reference: Option<String>,
    /// 包裹的说明，模型本轮读到；不可信数据，sidecar 用代码围栏包起来。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

fn over(value: Option<&str>, max_chars: usize) -> bool {
    value.is_some_and(|text| text.chars().count() > max_chars)
}

fn bad_id(value: &str) -> bool {
    value.trim().is_empty() || over(Some(value), limits::ID_MAX_CHARS)
}

/// 让这一条不可用的第一个字段；`None` 表示可以转发。
fn violation(note: &PluginChipNote) -> Option<&'static str> {
    let checks = [
        (field::PLUGIN_ID, bad_id(&note.plugin_id)),
        (field::CHIP_ID, bad_id(&note.chip_id)),
        (
            field::PLUGIN_NAME,
            over(note.plugin_name.as_deref(), limits::ID_MAX_CHARS),
        ),
        (
            field::LABEL,
            over(Some(&note.label), limits::LABEL_MAX_CHARS),
        ),
        (
            field::REF,
            over(note.reference.as_deref(), limits::REF_MAX_CHARS),
        ),
        (
            field::TEXT,
            over(note.text.as_deref(), limits::TEXT_MAX_CHARS),
        ),
    ];
    checks
        .into_iter()
        .find_map(|(name, violated)| violated.then_some(name))
}

/// 整理前端传来的包裹说明；没有可用条目时返回空表（sidecar 载荷里随之省略）。
pub(super) fn sanitize(items: Option<&[PluginChipNote]>) -> Vec<PluginChipNote> {
    let items = items.unwrap_or_default();
    let mut kept = Vec::new();
    for (index, note) in items.iter().enumerate() {
        if let Some(reason) = violation(note) {
            tracing::warn!(
                index,
                field = reason,
                "plugin chip note dropped: empty or over limit"
            );
            continue;
        }
        if kept.len() == limits::MAX_ITEMS {
            let dropped = items.len() - index;
            tracing::warn!(
                dropped,
                max = limits::MAX_ITEMS,
                "plugin chip notes over count limit"
            );
            break;
        }
        kept.push(note.clone());
    }
    kept
}

#[cfg(test)]
mod tests {
    use super::super::SendMessageRequest;
    use super::*;
    use serde_json::{json, Value};

    fn parse(chips: Option<Value>) -> SendMessageRequest {
        let mut body = json!({
            "message": "hi",
            "thread_id": "t",
            "stream_id": "s",
            "model_key": "gpt-real",
        });
        if let Some(chips) = chips {
            body["plugin_chips"] = chips;
        }
        serde_json::from_value(body).unwrap()
    }

    fn payload(request: &SendMessageRequest) -> Value {
        serde_json::to_value(request.sidecar_payload("quota".into()).unwrap()).unwrap()
    }

    fn note(chip_id: &str) -> PluginChipNote {
        PluginChipNote {
            plugin_id: "demo.plugin".to_owned(),
            plugin_name: None,
            chip_id: chip_id.to_owned(),
            label: "第 47 周".to_owned(),
            reference: Some("week-47".to_owned()),
            text: None,
        }
    }

    #[test]
    fn chips_are_omitted_when_absent_or_empty() {
        assert!(payload(&parse(None)).get("plugin_chips").is_none());
        assert!(payload(&parse(Some(json!([]))))
            .get("plugin_chips")
            .is_none());
        let blank = parse(Some(json!([{ "plugin_id": " ", "chip_id": "c" }])));
        assert!(payload(&blank).get("plugin_chips").is_none());
    }

    #[test]
    fn chips_are_forwarded_with_wire_names() {
        let full = json!({
            "plugin_id": "demo.plugin",
            "plugin_name": "周报助手",
            "chip_id": "weekly-report",
            "label": "第 47 周",
            "ref": "week-47",
            "text": "按这份模板写本周周报",
        });
        let minimal = json!({ "plugin_id": "demo.plugin", "chip_id": "c", "label": "x" });
        let value = payload(&parse(Some(json!([full.clone(), minimal.clone()]))));
        assert_eq!(value["plugin_chips"], json!([full, minimal]));
    }

    #[test]
    fn over_limit_items_are_dropped_not_cut() {
        let at_limit = PluginChipNote {
            label: "名".repeat(limits::LABEL_MAX_CHARS),
            text: Some("字".repeat(limits::TEXT_MAX_CHARS)),
            reference: Some("r".repeat(limits::REF_MAX_CHARS)),
            ..note("at-limit")
        };
        let long_label = PluginChipNote {
            label: "名".repeat(limits::LABEL_MAX_CHARS + 1),
            ..note("long-label")
        };
        let long_ref = PluginChipNote {
            reference: Some("r".repeat(limits::REF_MAX_CHARS + 1)),
            ..note("long-ref")
        };
        let long_text = PluginChipNote {
            text: Some("字".repeat(limits::TEXT_MAX_CHARS + 1)),
            ..note("long-text")
        };
        let long_id = note(&"c".repeat(limits::ID_MAX_CHARS + 1));
        let items = [at_limit.clone(), long_label, long_ref, long_text, long_id];
        assert_eq!(sanitize(Some(items.as_slice())), vec![at_limit]);
        assert!(sanitize(None).is_empty());
    }

    #[test]
    fn items_over_count_are_dropped() {
        let items: Vec<_> = (0..limits::MAX_ITEMS + 3)
            .map(|index| note(&format!("c-{index}")))
            .collect();
        let kept = sanitize(Some(items.as_slice()));
        assert_eq!(kept, items[..limits::MAX_ITEMS].to_vec());
    }

    #[test]
    fn chips_without_chip_id_are_rejected() {
        let mut body = json!({ "message": "x", "thread_id": "t", "stream_id": "s" });
        body["plugin_chips"] = json!([{ "plugin_id": "demo.plugin", "label": "x" }]);
        assert!(serde_json::from_value::<SendMessageRequest>(body).is_err());
    }
}
