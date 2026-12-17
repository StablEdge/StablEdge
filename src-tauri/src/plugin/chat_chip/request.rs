//! overrides（命令入参、桥方法、Worker 返回的 `insert`）的长度与路径校验。超限拒绝、不截断：
//! 长度超限 → `PLUGIN_CHAT_CHIP_TOO_LARGE`，路径越界 / 不在 `files` → `…_RESOURCE_INVALID`，
//! 空串、控制字符、重复文件 → `PLUGIN_INVALID_REQUEST`。

use std::collections::{BTreeMap, HashSet};

use super::view::PluginChatChipOverrides;
use crate::commands::error::SerializableError;
use crate::plugin::codes::{
    PLUGIN_CHAT_CHIP_RESOURCE_INVALID, PLUGIN_CHAT_CHIP_TOO_LARGE, PLUGIN_INVALID_REQUEST,
};
use crate::plugin::manifest::{
    chat_chip_ids, valid_chat_chip_resource_path, valid_chat_chip_text, PluginManifest,
    MAX_CHAT_CHIP_FILES, MAX_CHAT_CHIP_LABEL_CHARS, MAX_CHAT_CHIP_REF_CHARS,
    MAX_CHAT_CHIP_TEXT_CHARS,
};
use crate::plugin::starter::view::PluginStarterInsert;

const FIELD_LABEL: &str = "label";
const FIELD_REF: &str = "ref";
const FIELD_TEXT: &str = "text";
const FIELD_FILES: &str = "files";

fn too_large(field: &str, limit: usize) -> SerializableError {
    SerializableError::new(
        PLUGIN_CHAT_CHIP_TOO_LARGE,
        format!("overrides.{field} exceeds {limit}"),
    )
}

fn invalid(field: &str) -> SerializableError {
    SerializableError::new(
        PLUGIN_INVALID_REQUEST,
        format!("overrides.{field} is invalid"),
    )
}

/// 单行、非空白、不含控制字符，且不超过 `limit` 个字符。
fn check_single_line(field: &str, value: &str, limit: usize) -> Result<(), SerializableError> {
    if value.chars().count() > limit {
        return Err(too_large(field, limit));
    }
    if value.trim().is_empty() || value.chars().any(char::is_control) {
        return Err(invalid(field));
    }
    Ok(())
}

fn check_files(
    files: &[String],
    declared: &BTreeMap<String, String>,
) -> Result<(), SerializableError> {
    if files.len() > MAX_CHAT_CHIP_FILES {
        return Err(too_large(FIELD_FILES, MAX_CHAT_CHIP_FILES));
    }
    let mut seen = HashSet::new();
    for path in files {
        if !valid_chat_chip_resource_path(path, declared) {
            return Err(SerializableError::new(
                PLUGIN_CHAT_CHIP_RESOURCE_INVALID,
                format!("{path}: must be a payload/ path listed in files"),
            ));
        }
        if !seen.insert(path.as_str()) {
            return Err(invalid(FIELD_FILES));
        }
    }
    Ok(())
}

/// 校验 overrides；`declared` 是插件签名清单的 `files` 表。
pub fn validate_overrides(
    overrides: &PluginChatChipOverrides,
    declared: &BTreeMap<String, String>,
) -> Result<(), SerializableError> {
    if let Some(label) = overrides.label.as_deref() {
        check_single_line(FIELD_LABEL, label, MAX_CHAT_CHIP_LABEL_CHARS)?;
    }
    if let Some(reference) = overrides.reference.as_deref() {
        check_single_line(FIELD_REF, reference, MAX_CHAT_CHIP_REF_CHARS)?;
    }
    if let Some(text) = overrides.text.as_deref() {
        if text.chars().count() > MAX_CHAT_CHIP_TEXT_CHARS {
            return Err(too_large(FIELD_TEXT, MAX_CHAT_CHIP_TEXT_CHARS));
        }
        if !valid_chat_chip_text(text) {
            return Err(invalid(FIELD_TEXT));
        }
    }
    if let Some(files) = overrides.files.as_deref() {
        check_files(files, declared)?;
    }
    Ok(())
}

/// Worker / 示例卡给出的 `insert` 去掉 `chip` 后就是 overrides。
pub fn insert_overrides(insert: &PluginStarterInsert) -> PluginChatChipOverrides {
    PluginChatChipOverrides {
        label: insert.label.clone(),
        reference: insert.reference.clone(),
        text: insert.text.clone(),
        files: insert.files.clone(),
    }
}

/// invoke 卡的 Worker 返回值里的 `insert`：没有这个键是 `Ok(None)`；有就必须形状对、chip 是本
/// 插件声明的、overrides 合规，否则 `Err`（整次调用按失败处理，不悄悄丢）。
pub fn declared_insert(
    manifest: &PluginManifest,
    result: &serde_json::Value,
) -> Result<Option<PluginStarterInsert>, String> {
    let Some(value) = result.get("insert") else {
        return Ok(None);
    };
    let insert: PluginStarterInsert =
        serde_json::from_value(value.clone()).map_err(|error| format!("insert: {error}"))?;
    if !chat_chip_ids(manifest).contains(insert.chip.as_str()) {
        return Err(format!("insert: chip is not declared: {}", insert.chip));
    }
    validate_overrides(&insert_overrides(&insert), &manifest.files)
        .map_err(|error| format!("insert: {}", error.message))?;
    Ok(Some(insert))
}
