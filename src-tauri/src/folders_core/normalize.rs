//! 入参规范化的纯函数：名字、图标、颜色、新 id、重排顺序。

use std::collections::HashSet;

use super::constants::{
    DEFAULT_FOLDER_COLOR, DEFAULT_FOLDER_ICON, FOLDER_COLOR_KEYS, FOLDER_ICON_KEYS,
    FOLDER_ID_PREFIX, MAX_FOLDER_NAME_CHARS,
};
use super::types::FolderError;

/// trim 后截到 [`MAX_FOLDER_NAME_CHARS`] 个字符；trim 后为空报 [`FolderError::NameInvalid`]。
pub fn folder_name(raw: &str) -> Result<String, FolderError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(FolderError::NameInvalid);
    }
    let name: String = trimmed.chars().take(MAX_FOLDER_NAME_CHARS).collect();
    // 截断后末尾可能留下空白（原文第 40 个字符是空格），再 trim 一次与前端显示一致。
    Ok(name.trim_end().to_owned())
}

/// 键表里的图标（返回静态串，便于直接存）；不认识返回 `None`。
pub fn known_icon(raw: &str) -> Option<&'static str> {
    FOLDER_ICON_KEYS.iter().copied().find(|key| *key == raw)
}

/// 键表里的颜色；不认识返回 `None`。
pub fn known_color(raw: &str) -> Option<&'static str> {
    FOLDER_COLOR_KEYS.iter().copied().find(|key| *key == raw)
}

pub fn icon_or_default(raw: Option<&str>) -> &'static str {
    raw.and_then(known_icon).unwrap_or(DEFAULT_FOLDER_ICON)
}

pub fn color_or_default(raw: Option<&str>) -> &'static str {
    raw.and_then(known_color).unwrap_or(DEFAULT_FOLDER_COLOR)
}

pub(super) fn new_folder_id() -> String {
    format!("{FOLDER_ID_PREFIX}{}", uuid::Uuid::new_v4())
}

/// 重排后的 id 顺序：`ordered` 里的在前（按给定顺序），`current`（已按存储顺序排好）里没列出的
/// 按原顺序接在后面（别的窗口刚建的分组不会被挤丢）。`ordered` 含不属于这个项目或重复的 id 时报
/// [`FolderError::ReorderMismatch`]。
pub(super) fn reorder_ids(
    current: &[(String, i64)],
    ordered: &[String],
) -> Result<Vec<String>, FolderError> {
    let known: HashSet<&str> = current.iter().map(|(id, _)| id.as_str()).collect();
    let mut seen: HashSet<&str> = HashSet::with_capacity(ordered.len());
    for id in ordered {
        if !known.contains(id.as_str()) || !seen.insert(id.as_str()) {
            return Err(FolderError::ReorderMismatch);
        }
    }
    let mut next: Vec<String> = ordered.to_vec();
    next.extend(
        current
            .iter()
            .filter(|(id, _)| !seen.contains(id.as_str()))
            .map(|(id, _)| id.clone()),
    );
    Ok(next)
}
