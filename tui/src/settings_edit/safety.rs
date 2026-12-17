//! 安全设置（N8w）：执行确认开关、等待时间（范围取宿主 `limits`）、全局访问范围、本对话访问范围
//! （在对话里打开时才有）、终端日志读取、命令行无人值守权限（宿主给了才有，Q-318 S1），
//! 再按宿主给的卡片类别全集每类一项「不自动过期」开关。
//! 放宽类改动宿主先回确认码，面板出确认卡（见 [`super::panel`]）。

use serde_json::{Map, Value};

use super::{Edit, Item};
use crate::i18n::{t, tf};
use crate::protocol::settings_write::{fields, scopes, UNATTENDED_PROFILES};
use crate::sync_panels::label_or_raw;

/// 字段 → 显示名的语言键（确认卡里列改动也查它）。
pub(super) const LABELS: [(&str, &str); 7] = [
    (
        fields::CONFIRMATION_ENABLED,
        "tui:settingsEdit.safety.confirmationEnabled",
    ),
    (
        fields::APPROVAL_TIMEOUT_SECONDS,
        "tui:settingsEdit.safety.approvalTimeoutSeconds",
    ),
    (fields::ACCESS_SCOPE, "tui:settingsEdit.safety.accessScope"),
    (
        fields::THREAD_ACCESS_SCOPE,
        "tui:settingsEdit.safety.threadAccessScope",
    ),
    (
        fields::TERMINAL_LOGS_READABLE,
        "tui:settingsEdit.safety.terminalLogsReadable",
    ),
    (
        fields::CLI_UNATTENDED_PROFILE,
        "tui:settingsEdit.safety.cliUnattendedProfile",
    ),
    (
        fields::UNTIMED_CARD_CATEGORIES,
        "tui:settingsEdit.safety.untimedCardCategories",
    ),
];

/// 访问范围的两个取值，Enter 轮换。
const SCOPES: [&str; 2] = [scopes::RESTRICTED, scopes::FULL];

fn scope_choice() -> Edit {
    Edit::Choice(SCOPES.iter().map(|scope| (*scope).to_owned()).collect())
}
/// 卡片类别显示名的语言键前缀（宿主多了新类别就照原样显示）。
const CATEGORY_PREFIX: &str = "tui:settingsEdit.safety.category.";
/// 「不自动过期：<类别>」。
const UNTIMED_ITEM: &str = "tui:settingsEdit.safety.untimed";

fn label(field: &str) -> String {
    LABELS
        .iter()
        .find(|(name, _)| *name == field)
        .map_or_else(|| field.to_owned(), |(_, key)| t(key))
}

fn item(field: &str, value: Value, edit: Edit) -> Item {
    Item {
        key: field.to_owned(),
        label: label(field),
        value,
        edit,
    }
}

/// `in_thread`：面板是在某个对话里打开的（请求带了 `thread_id`），才列本对话那一项。
pub(super) fn items(data: &Value, in_thread: bool) -> Vec<Item> {
    let scope = &data[fields::ACCESS_SCOPE];
    let limit = &data[fields::LIMITS][fields::APPROVAL_TIMEOUT_SECONDS];
    let mut out = vec![
        item(
            fields::CONFIRMATION_ENABLED,
            data[fields::CONFIRMATION_ENABLED].clone(),
            Edit::Toggle,
        ),
        item(
            fields::APPROVAL_TIMEOUT_SECONDS,
            data[fields::APPROVAL_TIMEOUT_SECONDS].clone(),
            Edit::Count {
                min: limit[fields::MIN].as_u64(),
                max: limit[fields::MAX].as_u64(),
            },
        ),
        item(
            fields::ACCESS_SCOPE,
            scope[fields::SCOPE_GLOBAL].clone(),
            scope_choice(),
        ),
    ];
    if in_thread {
        out.push(item(
            fields::THREAD_ACCESS_SCOPE,
            scope[fields::SCOPE_EFFECTIVE].clone(),
            scope_choice(),
        ));
    }
    out.push(item(
        fields::TERMINAL_LOGS_READABLE,
        data[fields::TERMINAL_LOGS_READABLE].clone(),
        Edit::Toggle,
    ));
    // 老宿主没有这一项（桥 1.9.0 起）：不列。往宽改宿主先回确认码。
    let profile = &data[fields::CLI_UNATTENDED_PROFILE];
    if profile.is_string() {
        let options = UNATTENDED_PROFILES
            .iter()
            .map(|p| (*p).to_owned())
            .collect();
        out.push(item(
            fields::CLI_UNATTENDED_PROFILE,
            profile.clone(),
            Edit::Choice(options),
        ));
    }
    let untimed = untimed(data);
    let categories = data[fields::CARD_TIMEOUT_CATEGORIES]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str);
    out.extend(categories.map(|category| Item {
        key: category.to_owned(),
        label: tf(
            UNTIMED_ITEM,
            &[("category", &label_or_raw(CATEGORY_PREFIX, category))],
        ),
        value: Value::Bool(untimed.iter().any(|name| name == category)),
        edit: Edit::Member(fields::UNTIMED_CARD_CATEGORIES),
    }));
    out
}

/// 当前不自动过期的类别。
fn untimed(data: &Value) -> Vec<String> {
    data[fields::UNTIMED_CARD_CATEGORIES]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect()
}

/// 轮换到下一个取值（当前值认不出就从第一个开始）。
pub(super) fn next_choice(options: &[String], value: &Value) -> Value {
    let at = options
        .iter()
        .position(|option| value.as_str() == Some(option.as_str()));
    let next = at.map_or(0, |i| (i + 1) % options.len().max(1));
    options
        .get(next)
        .map_or(Value::Null, |option| Value::from(option.as_str()))
}

/// 翻转一个类别：整份列表替换（按宿主给的全集排序），`base` 带改前的列表。
pub(super) fn member_params(data: &Value, item: &Item, list_field: &str) -> Value {
    let before = data[list_field].clone();
    let mut wanted = untimed(data);
    if item.value.as_bool().unwrap_or_default() {
        wanted.retain(|name| *name != item.key);
    } else {
        wanted.push(item.key.clone());
    }
    let order: Vec<&str> = data[fields::CARD_TIMEOUT_CATEGORIES]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    wanted.sort_by_key(|name| order.iter().position(|known| known == name));
    let mut base = Map::new();
    base.insert(list_field.to_owned(), before);
    let mut params = Map::new();
    params.insert(list_field.to_owned(), Value::from(wanted));
    params.insert(fields::BASE.to_owned(), Value::Object(base));
    Value::Object(params)
}

#[cfg(test)]
#[path = "safety_tests.rs"]
mod tests;
