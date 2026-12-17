//! `plugin_chat_chip_resolve` / `plugin_chat_chip_list` 交给前端的形状与入参。字段 camelCase。

use serde::{Deserialize, Serialize};

use crate::plugin::manifest::PluginChatChipOpenKind;

/// 双击 / 回车包裹时打开什么；没声明时是 `{ kind: "none", id: null }`。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PluginChatChipOpenView {
    pub kind: PluginChatChipOpenKind,
    pub id: Option<String>,
}

/// 一个已复制进对话附件目录的包内文件（与用户自己加的附件同一条管线、同一种 `tf-*` 路径）。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PluginChatChipAttachment {
    pub id: String,
    /// 包内文件名（不含目录）。
    pub name: String,
    pub size: u64,
    pub stored_path: String,
    /// 小图的缩略图（同 `chat_attachment_copy_local`）；不是图片或解不出来时为 `null`。
    pub thumbnail_data_url: Option<String>,
}

/// 可以直接放进输入框的包裹。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PluginChatChip {
    pub plugin_id: String,
    /// 按 locale 解析后的插件展示名（i18n display_name → display_name → name）。
    pub plugin_name: String,
    /// 已签名：官方签名或随应用内置的插件；未签名插件前端加「未验证」角标。
    pub verified: bool,
    /// 发布者：签名清单的 `publisher`（插件卡片「发布者」同一字段），空白时为 `null`。
    pub publisher: Option<String>,
    pub chip_id: String,
    pub title: String,
    pub description: Option<String>,
    /// 包内图标的 data URL（SVG 用 `image/svg+xml`）；没声明或读不出时回退插件图标，再没有为 `null`。
    pub icon_data_url: Option<String>,
    /// `overrides.label` ?? 本地化后的 `title`。
    pub label: String,
    #[serde(rename = "ref")]
    pub reference: Option<String>,
    /// `overrides.text` ?? 清单 `content.text`。
    pub text: Option<String>,
    pub attachments: Vec<PluginChatChipAttachment>,
    pub open: PluginChatChipOpenView,
}

/// `plugin_chat_chip_list` 的一项：悬停卡、失效态判断和拖拽预览用。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PluginChatChipDecl {
    pub plugin_id: String,
    pub plugin_name: String,
    pub verified: bool,
    pub publisher: Option<String>,
    pub chip_id: String,
    pub title: String,
    pub description: Option<String>,
    pub icon_data_url: Option<String>,
    pub open: PluginChatChipOpenView,
}

/// `plugin_chat_chip_resolve` 的可选覆盖内容。上限见 `manifest::limits`，超限拒绝不截断。
/// `files` 给了就**替换**清单 `content.files`（不追加）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PluginChatChipOverrides {
    #[serde(default)]
    #[specta(optional)]
    pub label: Option<String>,
    #[serde(default, rename = "ref")]
    #[specta(optional)]
    pub reference: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub text: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub files: Option<Vec<String>>,
}
