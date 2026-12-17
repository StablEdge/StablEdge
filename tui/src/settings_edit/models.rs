//! 模型（N7）：每个槽位一项，在「跟随默认」和宿主给的可用模型里轮换；兜底模型链交给外部编辑器（一行一个
//! 模型）；提示词缓存时长在宿主给的取值里轮换。各槽思考强度终端暂不改（图形版改）。

use serde_json::{Map, Value};

use super::{field_params, Edit, Item};
use crate::i18n::t;
use crate::protocol::settings_write::fields;
use crate::sync_panels::label_or_raw;

/// 非槽位字段 → 显示名的语言键（槽位按 [`SLOT_PREFIX`] 查）。
pub(super) const LABELS: [(&str, &str); 2] = [
    (
        fields::FALLBACK_MODELS,
        "tui:settingsEdit.models.fallbackModels",
    ),
    (
        fields::PROMPT_CACHE_TTL,
        "tui:settingsEdit.models.promptCacheTtl",
    ),
];

/// 槽位显示名的语言键前缀（宿主多了新槽位就照原样显示）。
const SLOT_PREFIX: &str = "tui:settingsEdit.models.slot.";
/// 兜底链行右边的「几个模型」。
const COUNT: &str = "tui:settingsEdit.models.count";

fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect()
}

fn label(field: &str) -> String {
    LABELS
        .iter()
        .find(|(name, _)| *name == field)
        .map_or_else(|| field.to_owned(), |(_, key)| t(key))
}

/// 先列槽位（按宿主给的顺序；sidecar 读不到时没有），再兜底链、提示词缓存。
pub(super) fn items(data: &Value) -> Vec<Item> {
    let mut choices = vec![fields::AUTO.to_owned()];
    choices.extend(strings(&data[fields::MODELS]));
    let mut out: Vec<Item> = strings(&data[fields::SLOTS])
        .into_iter()
        .map(|slot| Item {
            label: label_or_raw(SLOT_PREFIX, &slot),
            value: data[fields::ASSIGNMENTS][slot.as_str()].clone(),
            edit: Edit::Choice(choices.clone()),
            key: slot,
        })
        .collect();
    out.push(Item {
        key: fields::FALLBACK_MODELS.to_owned(),
        label: label(fields::FALLBACK_MODELS),
        value: data[fields::FALLBACK_MODELS].clone(),
        edit: Edit::Lines(COUNT),
    });
    out.push(Item {
        key: fields::PROMPT_CACHE_TTL.to_owned(),
        label: label(fields::PROMPT_CACHE_TTL),
        value: data[fields::PROMPT_CACHE_TTL].clone(),
        edit: Edit::Choice(strings(&data[fields::PROMPT_CACHE_TTLS])),
    });
    out
}

/// 写参数：槽位包在 `assignments` 里（`base` 同样只带这个槽位），其余同普通字段。
pub(super) fn params(item: &Item, value: Value) -> Value {
    if LABELS.iter().any(|(field, _)| *field == item.key) {
        return field_params(item, value);
    }
    let wrap = |slot_value: Value| {
        let mut slot = Map::new();
        slot.insert(item.key.clone(), slot_value);
        let mut outer = Map::new();
        outer.insert(fields::ASSIGNMENTS.to_owned(), Value::Object(slot));
        Value::Object(outer)
    };
    let mut params = wrap(value);
    params[fields::BASE] = wrap(item.value.clone());
    params
}

#[cfg(test)]
#[path = "models_tests.rs"]
mod tests;
