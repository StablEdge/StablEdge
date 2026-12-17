use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::{
    ai_runtime, PluginAgentIntegration, PluginContributions, PluginCredentialManifest,
    PluginEventChannelManifest, PluginTriggerManifest, PluginWorkerManifest,
    PluginWorkspaceManifest, ResourceLimits,
};

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginRequestedPermission {
    pub permission: String,
    pub worker: String,
    #[serde(default)]
    pub optional: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<PluginPermissionScope>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginPermissionScope {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub domains: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub methods: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub paths: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub allow_insecure_http: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginIcon {
    pub resource_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginI18nWorkspaceTitle {
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginI18nLanguage {
    pub locale: String,
    pub label: String,
    pub display_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub workspaces: BTreeMap<String, PluginI18nWorkspaceTitle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ui_catalog: Option<String>,
    /// `contributions.starter_cards[].id` → 本语言的卡片文字；缺的卡回退到清单原文。
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    #[specta(optional)]
    pub starter_cards: BTreeMap<String, super::PluginI18nStarterCard>,
    /// `contributions.chat_chips[].id` → 本语言的包裹标题与说明；缺的回退到清单原文。
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    #[specta(optional)]
    pub chat_chips: BTreeMap<String, super::PluginI18nChatChip>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginI18n {
    pub default_locale: String,
    pub languages: Vec<PluginI18nLanguage>,
}

/// `ui.theme`：插件 UI 是否套用宿主主题样式表（`__stabledge_theme.css`）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub enum PluginUiTheme {
    /// 默认：宿主在入口 HTML 里注入主题样式表。
    #[default]
    #[serde(rename = "host")]
    Host,
    /// 插件自带视觉，不注入样式表；SDK 仍照常设置 `data-theme`。
    #[serde(rename = "none")]
    Disabled,
}

/// 插件 UI 的宿主级设置。字段缺省时不序列化，签名字节与清单原文一致。
#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginUiManifest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub theme: Option<PluginUiTheme>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginRequiredService {
    pub service_id: String,
    pub version: String,
    pub worker: String,
    #[serde(default)]
    pub optional: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginManifest {
    pub schema_version: u32,
    pub plugin_id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<PluginIcon>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub i18n: Option<PluginI18n>,
    pub version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entrypoint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protocol_version: Option<String>,
    pub minimum_app_version: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub capabilities: Vec<String>,
    #[serde(default)]
    pub network_domains: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resource_limits: Option<ResourceLimits>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub workspaces: Vec<PluginWorkspaceManifest>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_integration: Option<PluginAgentIntegration>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contributions: Option<PluginContributions>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub workers: Vec<PluginWorkerManifest>,
    /// Host 托管的后台触发器。调度身份来自插件 activation，不依赖 Workspace。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[specta(optional)]
    pub triggers: Vec<PluginTriggerManifest>,
    /// Host-owned long-lived connections. Workers receive bounded event envelopes only.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[specta(optional)]
    pub event_channels: Vec<PluginEventChannelManifest>,
    /// OS Keyring 中具名槽位的声明；清单只描述注入位置，不包含任何明文。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[specta(optional)]
    pub credentials: Vec<PluginCredentialManifest>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub requested_permissions: Vec<PluginRequestedPermission>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub required_services: Vec<PluginRequiredService>,
    /// 宿主托管 AI 运行时的声明。与 `runtime.ai` 权限互为充要条件（见 [`Self::validate_v3`]）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_runtime: Option<ai_runtime::PluginAiRuntime>,
    /// 插件 UI 的宿主级设置（主题样式表开关）。位置要在 `platforms` 前：v2 的签名字节按字段顺序序列化，
    /// 与 `scripts/package-plugin.mjs` 的 legacyFieldOrder 一致。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub ui: Option<PluginUiManifest>,
    pub platforms: Vec<String>,
    pub files: BTreeMap<String, String>,
    pub publisher: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub publisher_key_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signature: Option<String>,
}

impl PluginManifest {
    /// 入口 HTML 是否注入宿主主题样式表；未声明 `ui.theme` 时默认注入。
    pub fn uses_host_theme(&self) -> bool {
        self.ui.as_ref().and_then(|ui| ui.theme).unwrap_or_default() == PluginUiTheme::Host
    }
}

#[derive(Debug, thiserror::Error)]
pub enum ManifestError {
    #[error("manifest json is invalid: {0}")]
    InvalidJson(#[from] serde_json::Error),
    #[error("manifest field is invalid: {0}")]
    InvalidField(&'static str),
    #[error("plugin platform is unsupported")]
    UnsupportedPlatform,
    #[error("plugin file is missing or changed: {0}")]
    HashMismatch(String),
    #[error("plugin signature is invalid")]
    InvalidSignature,
    #[error("plugin requires app version {0}")]
    AppVersionUnsupported(String),
    #[error("plugin icon is invalid: {0}")]
    IconInvalid(String),
    #[error("plugin i18n is invalid: {0}")]
    I18nInvalid(String),
    #[error("plugin type is invalid")]
    TypeInvalid,
    /// 示例卡背景图的文件头、大小、尺寸或动图检查不通过（见 `plugin::starter::image`）。
    #[error("plugin starter card image is invalid: {0}")]
    StarterImageInvalid(String),
    /// 对话包裹引用的包内资源越界、不在 `files` 里，或图标不是图片（见 `plugin::chat_chip`）。
    #[error("plugin chat chip resource is invalid: {0}")]
    ChatChipResourceInvalid(String),
    /// 对话包裹的图标或附件超过大小上限。
    #[error("plugin chat chip resource is too large: {0}")]
    ChatChipTooLarge(String),
    /// 插件名命中保留名单；映射为 `PLUGIN_MANIFEST_INVALID`。
    #[error("plugin name uses a reserved name: {0}")]
    ReservedName(String),
}
