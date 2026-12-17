//! 提示词补充（N12）：每条管线一项，内容用外部编辑器改（临时文件 `.md`），空格启停，D 清空。
//! 正文只在内存里经过，不写日志。

use serde_json::{json, Value};

use super::{Edit, Item};
use crate::i18n::tf;
use crate::protocol::settings_write::fields;
use crate::sync_panels::label_or_raw;

/// 管线显示名的语言键前缀（后接线上的管线名；宿主多了新管线就照原样显示）。
const PIPELINE_PREFIX: &str = "tui:settingsEdit.promptSupplement.pipeline.";
/// 给编辑器的临时文件扩展名（按 Markdown 高亮）。
pub(super) const EXTENSION: &str = ".md";

/// 宿主列的每条管线一项；已有补充的 `value` 是 `{content, enabled}`，没有为 `null`。
pub(super) fn items(data: &Value) -> Vec<Item> {
    let written = data[fields::ITEMS].as_array().cloned().unwrap_or_default();
    data[fields::PIPELINES]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|pipeline| {
            let value = written
                .iter()
                .find(|item| item[fields::PIPELINE] == pipeline)
                .map_or(Value::Null, |item| {
                    json!({
                        fields::CONTENT: item[fields::CONTENT],
                        fields::ENABLED: item[fields::ENABLED],
                    })
                });
            Item {
                key: pipeline.to_owned(),
                label: label_or_raw(PIPELINE_PREFIX, pipeline),
                value,
                edit: Edit::Prompt,
            }
        })
        .collect()
}

/// 当前内容（没有为空串）与启用状态（没有时新写的默认启用）。
pub(super) fn current(item: &Item) -> (String, bool) {
    let content = item.value[fields::CONTENT]
        .as_str()
        .unwrap_or_default()
        .to_owned();
    let enabled = item.value[fields::ENABLED].as_bool().unwrap_or(true);
    (content, enabled)
}

/// 写参数：只替换这条管线；`base` 是上次读到的 `{content, enabled}` 或 `null`。
pub(super) fn params(item: &Item, content: &str, enabled: bool) -> Value {
    json!({
        fields::PIPELINE: item.key,
        fields::CONTENT: content,
        fields::ENABLED: enabled,
        fields::BASE: item.value,
    })
}

/// 右边那段：未设置，或「已启用 / 已停用 · N 字」。
pub(super) fn summary(item: &Item) -> String {
    if item.value.is_null() {
        return crate::i18n::t("tui:settingsEdit.value.unset");
    }
    let (content, enabled) = current(item);
    let chars = content.chars().count().to_string();
    let key = if enabled {
        "tui:settingsEdit.promptSupplement.enabled"
    } else {
        "tui:settingsEdit.promptSupplement.disabled"
    };
    tf(key, &[("chars", &chars)])
}
