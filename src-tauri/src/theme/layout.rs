//! 布局参数与面板摆放校验（方案 2.8）。面板树只许内置面板和最多一个 `pluginSlot` 占位，
//! 树深 ≤ 6、叶子 ≤ 12、分割比例 0.1～0.9；叶子 id 一律由宿主重新生成，作者写的不用。
//! 前端的数据结构见 `src/stores/workspaceLayoutTree.ts`（`WorkspaceNode`）。

use super::codes;
use super::constants::{
    BUBBLE_MAX_WIDTH_MAX, BUBBLE_MAX_WIDTH_MIN, COMPOSER_MIN_HEIGHT_MAX, COMPOSER_MIN_HEIGHT_MIN,
    MAX_CHAT_COLUMN_CHARS, MAX_LAYOUT_SECTION_BYTES, SIDEBAR_WIDTH_MAX, SIDEBAR_WIDTH_MIN,
    WORKSPACE_MAX_DEPTH, WORKSPACE_MAX_LEAVES, WORKSPACE_MAX_PLUGIN_SLOTS, WORKSPACE_RATIO_MAX,
    WORKSPACE_RATIO_MIN,
};
use super::manifest::ThemeLayout;
use super::report::ThemeIssue;
#[cfg(feature = "gui")]
use super::{
    constants::MAX_LAYOUT_BACKUP_BYTES,
    error::{ThemeError, ThemeResult},
};
use serde_json::{json, Map, Value};

const KEY_ROOT: &str = "root";
const KEY_TAB_KIND_PANE: &str = "tabKindPane";
const KEY_HIDDEN: &str = "hidden";
const KEY_TYPE: &str = "type";
const KEY_KIND: &str = "kind";
const KEY_LEAF_ID: &str = "leafId";
const KEY_DIRECTION: &str = "direction";
const KEY_RATIO: &str = "ratio";
const KEY_CHILDREN: &str = "children";
const TYPE_LEAF: &str = "leaf";
const TYPE_SPLIT: &str = "split";
const DIRECTIONS: &[&str] = &["row", "column"];
const KIND_EDITOR: &str = "editor";
const KIND_PLUGIN_SLOT: &str = "pluginSlot";
/// 只能出现一次的内置面板，leaf id 就是种类名。
const SINGLETON_KINDS: &[&str] = &["file", "conversation", "terminal"];
const EDITOR_LEAF_PREFIX: &str = "editor:";
const EDITOR_PANE_PREFIX: &str = "pane-theme-";
const PLUGIN_SLOT_LEAF_ID: &str = "pluginSlot";
const EDITOR_PANE_HEX_LEN: usize = 8;
const FIELD_WORKSPACE: &str = "layout.workspace";

fn issue(message: impl Into<String>, field: &str) -> ThemeIssue {
    ThemeIssue::new(codes::LAYOUT_INVALID, message, Some(field.to_string()))
}

fn in_range(value: Option<f64>, min: f64, max: f64) -> bool {
    value.is_none_or(|value| value.is_finite() && (min..=max).contains(&value))
}

/// 校验并规范化 `layout`；面板树叶子 id 重新生成。
pub fn validate_layout(layout: &ThemeLayout, errors: &mut Vec<ThemeIssue>) -> ThemeLayout {
    let mut out = layout.clone();
    if !in_range(layout.sidebar_width, SIDEBAR_WIDTH_MIN, SIDEBAR_WIDTH_MAX) {
        errors.push(issue("侧栏宽度超出 200～360", "layout.sidebarWidth"));
    }
    if !in_range(
        layout.composer_min_height,
        COMPOSER_MIN_HEIGHT_MIN,
        COMPOSER_MIN_HEIGHT_MAX,
    ) {
        errors.push(issue(
            "输入框最小高度超出 40～72",
            "layout.composerMinHeight",
        ));
    }
    if !in_range(
        layout.bubble_max_width,
        BUBBLE_MAX_WIDTH_MIN,
        BUBBLE_MAX_WIDTH_MAX,
    ) {
        errors.push(issue("气泡最大宽度超出 60%～100%", "layout.bubbleMaxWidth"));
    }
    if let Some(column) = &layout.chat_column {
        let valid = !column.is_empty()
            && column.len() <= MAX_CHAT_COLUMN_CHARS
            && column
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-');
        if !valid {
            errors.push(issue("对话列宽档位名不合法", "layout.chatColumn"));
        }
    }
    if let Some(workspace) = &layout.workspace {
        match normalize_workspace(workspace) {
            Ok(normalized) => out.workspace = Some(normalized),
            Err(message) => errors.push(issue(message, FIELD_WORKSPACE)),
        }
    }
    out
}

struct TreeStats {
    leaves: usize,
    plugin_slots: usize,
    singletons: Vec<String>,
}

fn normalize_workspace(workspace: &Value) -> Result<Value, String> {
    let object = workspace.as_object().ok_or("面板布局必须是对象")?;
    if let Some(key) = object
        .keys()
        .find(|key| ![KEY_ROOT, KEY_TAB_KIND_PANE, KEY_HIDDEN].contains(&key.as_str()))
    {
        return Err(format!("面板布局有未知字段 {key}"));
    }
    let root = object.get(KEY_ROOT).ok_or("面板布局缺 root")?;
    let mut stats = TreeStats {
        leaves: 0,
        plugin_slots: 0,
        singletons: Vec::new(),
    };
    let root = normalize_node(root, 1, &mut stats)?;
    let mut out = Map::new();
    out.insert(KEY_ROOT.into(), root);
    for key in [KEY_TAB_KIND_PANE, KEY_HIDDEN] {
        let section = object.get(key).cloned().unwrap_or_else(|| json!({}));
        let flat = section.as_object().is_some_and(|map| {
            map.values()
                .all(|value| value.is_string() || value.is_boolean())
        });
        if !flat || section.to_string().len() > MAX_LAYOUT_SECTION_BYTES {
            return Err(format!("{key} 必须是只含字符串或布尔值的对象"));
        }
        out.insert(key.into(), section);
    }
    Ok(Value::Object(out))
}

fn normalize_node(node: &Value, depth: usize, stats: &mut TreeStats) -> Result<Value, String> {
    if depth > WORKSPACE_MAX_DEPTH {
        return Err(format!("面板树深度超过 {WORKSPACE_MAX_DEPTH}"));
    }
    let object = node.as_object().ok_or("面板树节点必须是对象")?;
    match object.get(KEY_TYPE).and_then(Value::as_str) {
        Some(TYPE_LEAF) => normalize_leaf(object, stats),
        Some(TYPE_SPLIT) => {
            let direction = object
                .get(KEY_DIRECTION)
                .and_then(Value::as_str)
                .filter(|value| DIRECTIONS.contains(value))
                .ok_or("分割方向只能是 row 或 column")?;
            let ratio = object
                .get(KEY_RATIO)
                .and_then(Value::as_f64)
                .filter(|value| (WORKSPACE_RATIO_MIN..=WORKSPACE_RATIO_MAX).contains(value))
                .ok_or("分割比例要在 0.1～0.9")?;
            let children = object
                .get(KEY_CHILDREN)
                .and_then(Value::as_array)
                .filter(|children| children.len() == 2)
                .ok_or("分割节点要正好两个子节点")?;
            let first = normalize_node(&children[0], depth + 1, stats)?;
            let second = normalize_node(&children[1], depth + 1, stats)?;
            Ok(json!({
                KEY_TYPE: TYPE_SPLIT,
                KEY_DIRECTION: direction,
                KEY_RATIO: ratio,
                KEY_CHILDREN: [first, second],
            }))
        }
        _ => Err("面板树节点 type 只能是 leaf 或 split".into()),
    }
}

/// 叶子可以写 `kind`，也可以写前端导出的 `leafId`；插件叶子必须先换成 `pluginSlot`。
fn leaf_kind(object: &Map<String, Value>) -> Result<String, String> {
    if let Some(kind) = object.get(KEY_KIND).and_then(Value::as_str) {
        return Ok(kind.to_string());
    }
    let leaf_id = object
        .get(KEY_LEAF_ID)
        .and_then(Value::as_str)
        .ok_or("叶子缺 kind")?;
    if leaf_id.starts_with(EDITOR_LEAF_PREFIX) {
        return Ok(KIND_EDITOR.to_string());
    }
    Ok(leaf_id.to_string())
}

fn normalize_leaf(object: &Map<String, Value>, stats: &mut TreeStats) -> Result<Value, String> {
    stats.leaves += 1;
    if stats.leaves > WORKSPACE_MAX_LEAVES {
        return Err(format!("面板叶子超过 {WORKSPACE_MAX_LEAVES} 个"));
    }
    let kind = leaf_kind(object)?;
    let leaf_id = if kind == KIND_EDITOR {
        format!(
            "{EDITOR_LEAF_PREFIX}{EDITOR_PANE_PREFIX}{}",
            super::ids::random_hex(EDITOR_PANE_HEX_LEN)
        )
    } else if kind == KIND_PLUGIN_SLOT {
        stats.plugin_slots += 1;
        if stats.plugin_slots > WORKSPACE_MAX_PLUGIN_SLOTS {
            return Err("pluginSlot 最多 1 个".into());
        }
        PLUGIN_SLOT_LEAF_ID.to_string()
    } else if SINGLETON_KINDS.contains(&kind.as_str()) {
        if stats.singletons.contains(&kind) {
            return Err(format!("{kind} 面板只能出现一次"));
        }
        stats.singletons.push(kind.clone());
        kind.clone()
    } else {
        return Err(format!("面板布局只许内置面板和 pluginSlot，不认 {kind}"));
    };
    Ok(json!({ KEY_TYPE: TYPE_LEAF, KEY_KIND: kind, KEY_LEAF_ID: leaf_id }))
}

/// `ui_theme_apply` 带来的布局备份：对宿主不透明，只校验大小和是不是对象。
#[cfg(feature = "gui")]
pub fn validate_layout_backup(backup: &Value) -> ThemeResult<()> {
    let bytes = serde_json::to_vec(backup)
        .map_err(|_| ThemeError::new(codes::LAYOUT_BACKUP_INVALID, "布局备份不是合法 JSON"))?;
    if !backup.is_object() || bytes.len() > MAX_LAYOUT_BACKUP_BYTES {
        return Err(ThemeError::new(
            codes::LAYOUT_BACKUP_INVALID,
            "布局备份必须是对象且不超过 64 KB",
        ));
    }
    Ok(())
}

#[cfg(test)]
#[path = "layout_tests.rs"]
mod tests;
