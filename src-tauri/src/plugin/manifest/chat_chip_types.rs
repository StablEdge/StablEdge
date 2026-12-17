//! manifest v3 对话包裹：`contributions.chat_chips`（0.4.6）。
//!
//! 和示例卡一样，可选字段一律 `Option` + 缺省不序列化，不补默认值：签名字节与作者写的原文
//! 一致，`scripts/plugin-manifest-contributions.mjs` 只需去掉 null。默认值（`open` 缺省为
//! `none`、图标缺省用插件图标）在运行时取，见 `plugin::chat_chip`。

use serde::{Deserialize, Serialize};

/// 双击 / 回车包裹时打开什么。`none` 不打开，也不许带 `id`。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginChatChipOpenKind {
    Workspace,
    Window,
    Page,
    None,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PluginChatChipOpen {
    pub kind: PluginChatChipOpenKind,
    /// `kind` 不是 `none` 时必填，指向本清单声明的 workspace / window / page。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub id: Option<String>,
}

/// 「引入」包裹时一起放进输入框的静态内容。
#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PluginChatChipContent {
    /// 随消息发给模型的说明文字。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub text: Option<String>,
    /// 包内文件（`payload/` 下、在签名 `files` 里），按普通附件放入。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub files: Option<Vec<String>>,
}

/// 一个对话包裹。长度与数量上限见 `limits`。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginChatChipContribution {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub description: Option<String>,
    /// 包内任意图片（PNG / JPEG / WebP / GIF / SVG），按文件头核对；缺省用插件图标。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub content: Option<PluginChatChipContent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub open: Option<PluginChatChipOpen>,
}

impl PluginChatChipContribution {
    /// 清单声明的静态附件（没写就是空）。
    pub fn static_files(&self) -> &[String] {
        self.content
            .as_ref()
            .and_then(|content| content.files.as_deref())
            .unwrap_or_default()
    }

    /// 是否引用了包内文件（图标或附件）；引用了就要求清单有 `files` 表。
    pub fn has_package_resources(&self) -> bool {
        self.icon.is_some() || !self.static_files().is_empty()
    }
}

/// `i18n.languages[].chat_chips.<id>`。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginI18nChatChip {
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub description: Option<String>,
}
