//! 联网调研（N9）：总开关，搜索引擎在宿主给的 `engines` 里轮换。

use serde_json::Value;

use super::{Edit, Item};
use crate::i18n::t;
use crate::protocol::settings_write::fields;

/// 字段 → 显示名的语言键，顺序就是显示顺序。
pub(super) const LABELS: [(&str, &str); 2] = [
    (fields::ENABLED, "tui:settingsEdit.webResearch.enabled"),
    (fields::ENGINE, "tui:settingsEdit.webResearch.engine"),
];

pub(super) fn items(data: &Value) -> Vec<Item> {
    let engines: Vec<String> = data[fields::ENGINES]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect();
    LABELS
        .iter()
        .map(|(field, label)| Item {
            key: (*field).to_owned(),
            label: t(label),
            value: data[*field].clone(),
            edit: if *field == fields::ENABLED {
                Edit::Toggle
            } else {
                Edit::Choice(engines.clone())
            },
        })
        .collect()
}

#[cfg(test)]
#[path = "web_research_tests.rs"]
mod tests;
