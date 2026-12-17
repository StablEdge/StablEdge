//! 子代理工作区（N11）：回收天数、单项目磁盘上限、影子仓库提醒阈值三个数（范围取宿主 `limits`，后两个
//! 留空为不限），影子仓库排除规则交给外部编辑器（一行一条）。

use serde_json::Value;

use super::{field_params, Edit, Item};
use crate::i18n::{t, tf};
use crate::protocol::settings_write::fields;

/// 字段 → 显示名的语言键，顺序就是显示顺序。
pub(super) const LABELS: [(&str, &str); 4] = [
    (fields::IDLE_DAYS, "tui:settingsEdit.subagentWs.idleDays"),
    (fields::MAX_REPO_GB, "tui:settingsEdit.subagentWs.maxRepoGb"),
    (
        fields::SHADOW_WARN_GB,
        "tui:settingsEdit.subagentWs.shadowWarnGb",
    ),
    (
        fields::SHADOW_EXCLUDES,
        "tui:settingsEdit.subagentWs.shadowExcludes",
    ),
];

/// 留空即不限的两个数。
const OPTIONAL: [&str; 2] = [fields::MAX_REPO_GB, fields::SHADOW_WARN_GB];

/// 排除规则行右边的「几条」。
const RULES: &str = "tui:settingsEdit.subagentWs.rules";

/// 列表交给外部编辑器时临时文件的扩展名。
pub(super) const EXTENSION: &str = ".txt";

pub(super) fn items(data: &Value) -> Vec<Item> {
    LABELS
        .iter()
        .map(|(field, label)| {
            let limit = &data[fields::LIMITS][*field];
            let (min, max) = (limit[fields::MIN].as_u64(), limit[fields::MAX].as_u64());
            let edit = if *field == fields::SHADOW_EXCLUDES {
                Edit::Lines(RULES)
            } else if OPTIONAL.contains(field) {
                Edit::OptionalCount { min, max }
            } else {
                Edit::Count { min, max }
            };
            Item {
                key: (*field).to_owned(),
                label: t(label),
                value: data[*field].clone(),
                edit,
            }
        })
        .collect()
}

/// 交给编辑器的初始内容：一行一条。
pub(super) fn initial(item: &Item) -> String {
    lines_of(&item.value).join("\n")
}

/// 编辑器改完的内容 → 写参数：按行拆，去掉首尾空白，空行不要。
pub(super) fn params(item: &Item, text: &str) -> Value {
    let lines: Vec<Value> = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(Value::from)
        .collect();
    field_params(item, Value::Array(lines))
}

/// 列表行右边的摘要：几条（语言键取自 [`Edit::Lines`]；宿主没给为 `None`，显示「未设置」）。
pub(super) fn summary(item: &Item) -> Option<String> {
    let Edit::Lines(key) = item.edit else {
        return None;
    };
    item.value
        .as_array()
        .map(|lines| tf(key, &[("count", &lines.len().to_string())]))
}

fn lines_of(value: &Value) -> Vec<&str> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect()
}

#[cfg(test)]
#[path = "subagent_ws_tests.rs"]
mod tests;
