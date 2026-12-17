//! 运行方式（N10）：编排开关、细粒度待办两个开关，最大迭代、子代理并发两个数（范围取宿主 `limits`）。

use serde_json::Value;

use super::{Edit, Item};
use crate::i18n::t;
use crate::protocol::settings_write::fields;

const HARNESS_ENABLED: &str = "harness_enabled";
const LITE_GRANULAR_TODOS_ENABLED: &str = "lite_granular_todos_enabled";
const MAX_ITERATIONS: &str = "max_iterations";
const SUBAGENT_MAX_CONCURRENCY: &str = "subagent_max_concurrency";

/// 字段 → 显示名的语言键，顺序就是显示顺序。
pub(super) const LABELS: [(&str, &str); 4] = [
    (HARNESS_ENABLED, "tui:settingsEdit.runtime.harnessEnabled"),
    (
        LITE_GRANULAR_TODOS_ENABLED,
        "tui:settingsEdit.runtime.liteGranularTodosEnabled",
    ),
    (MAX_ITERATIONS, "tui:settingsEdit.runtime.maxIterations"),
    (
        SUBAGENT_MAX_CONCURRENCY,
        "tui:settingsEdit.runtime.subagentMaxConcurrency",
    ),
];

/// 两个开关，其余是数。
const TOGGLES: [&str; 2] = [HARNESS_ENABLED, LITE_GRANULAR_TODOS_ENABLED];

pub(super) fn items(data: &Value) -> Vec<Item> {
    LABELS
        .iter()
        .map(|(field, label)| {
            let edit = if TOGGLES.contains(field) {
                Edit::Toggle
            } else {
                let limit = &data[fields::LIMITS][*field];
                Edit::Count {
                    min: limit[fields::MIN].as_u64(),
                    max: limit[fields::MAX].as_u64(),
                }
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
