//! `plugin_starter_cards_list` / `plugin_starter_card_invoke` / `plugin_starter_view_*` 交给前端的
//! 形状。字段 camelCase；只有交给插件页面的 [`PluginStarterViewContext`] 用 snake_case。

use serde::{Deserialize, Serialize};

use crate::plugin::manifest::{
    PluginStarterAction, PluginStarterBackgroundPosition, PluginSurfaceRef, PluginWindowSize,
};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginStarterCardSource {
    /// 清单 `contributions.starter_cards`。
    Static,
    /// `starter_provider` 上一次成功返回的缓存。
    Dynamic,
}

/// 一套背景，已由宿主校验。`image.url` 是包内图片的 data URL；渐变的 `css` 由宿主拼好。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PluginStarterLayerView {
    Image {
        url: String,
    },
    Gradient {
        angle: u16,
        stops: Vec<String>,
        css: String,
    },
    Color {
        color: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PluginStarterBackgroundView {
    pub light: PluginStarterLayerView,
    /// `null` 时前端用 `light` 压到 50% 亮度再盖深色遮罩。
    pub dark: Option<PluginStarterLayerView>,
    pub position: PluginStarterBackgroundPosition,
}

/// 一张可以直接渲染的示例卡。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PluginStarterCard {
    pub plugin_id: String,
    /// 按 locale 解析后的插件展示名（i18n display_name → display_name → name）。
    pub plugin_name: String,
    /// 插件声明了图标（口径同插件列表的 `hasIcon`）；为真时用 `plugin_icon_data_url` 取图。
    pub plugin_has_icon: bool,
    /// 安装时间（Unix 秒，与插件注册表一致），插件之间排序的第二关键字。
    pub plugin_installed_at: i64,
    pub card_id: String,
    pub label: String,
    /// 填入 / 发送的正文；清单没写时等于 `label`。
    pub prompt: String,
    /// 卡片动作。不能发的 `send` 卡宿主不返回（口径见 `starter_send_allowed`）。
    pub action: PluginStarterAction,
    /// 与 `action` 相同；保留字段只为兼容。
    pub declared_action: PluginStarterAction,
    /// 本插件的 send 卡能发：申请了 `agent.trigger`，且有工作区的插件已在至少一个工作区获授，
    /// 没有工作区的插件申请了即可。
    pub can_send: bool,
    /// 第一个已授予 `agent.trigger` 的工作区 id；没有工作区的插件恒为 `null`。仅供排查。
    pub trigger_workspace_id: Option<String>,
    /// 只在本插件的卡之间比较，大的在前；列表已按它排好。
    pub priority: i32,
    pub source: PluginStarterCardSource,
    /// 动态卡的过期时间（Unix 毫秒）；过期的卡宿主不再返回。
    pub expires_at: Option<i64>,
    pub background: Option<PluginStarterBackgroundView>,
    /// `insert` 卡引入的对话包裹 id（已核对是本插件清单声明的）；前端点卡时直接拿它调
    /// `plugin_chat_chip_resolve`。其他动作恒为 `null`。
    pub chip: Option<String>,
    /// 卡上的「查看」按钮；没声明（或动态卡的 view 不合规被丢掉）时为 `null`。
    pub view: Option<PluginStarterViewInfo>,
}

/// 「查看」按钮与浮层尺寸。`workspace` 和 `ref` 留在宿主，不交给前端。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PluginStarterViewInfo {
    /// 按 locale 解析：i18n `view_label` → 清单 `view.label` → `null`（前端用通用文案）。
    pub label: Option<String>,
    /// 包内图标的 data URL；没声明或读不出来时为 `null`。
    pub icon_url: Option<String>,
    /// 已代入缺省值。
    pub size: PluginWindowSize,
}

/// `plugin_starter_view_open` 的入参：只交插件、卡片和来源，workspace 与 `ref` 由宿主从当前
/// 卡片列表里取，前端无法伪造。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PluginStarterViewOpenRequest {
    pub plugin_id: String,
    pub card_id: String,
    pub source: PluginStarterCardSource,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PluginStarterViewCloseRequest {
    pub instance_id: String,
}

/// 原样经 `bridge.ready.initial_context.starter_view` 交给插件页面，所以用 snake_case。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
pub struct PluginStarterViewContext {
    pub card_id: String,
    pub source: PluginStarterCardSource,
    #[serde(rename = "ref")]
    pub reference: Option<String>,
    pub locale: String,
}

/// 浮层 iframe 所需的会话。`url` 含 token，只回给主窗口。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PluginStarterViewSession {
    pub plugin_id: String,
    pub workspace_id: String,
    pub instance_id: String,
    pub url: String,
    pub nonce: String,
    pub bridge_version: String,
    /// workspace 标题，已按 locale 解析（i18n `workspaces.<id>.title` → 清单原文）。
    pub title: String,
    pub expires_at: i64,
    pub initial_context: PluginStarterViewContext,
}

/// `plugin_starter_card_invoke` 的结果。
#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PluginStarterInvokeResult {
    /// invoke 卡：Worker 要求打开的界面，已核对是本插件清单里声明过的 workspace / window / page。
    pub opens: Option<PluginSurfaceRef>,
    /// send 卡：宿主复核过 `agent.trigger` 后交回的正文（已按 locale 解析）。前端把它当作用户
    /// 消息发出并标上来源「来自插件 X」；不走插件发起链路，不要求插件界面开着。
    pub send_prompt: Option<String>,
    /// insert 卡，或 invoke 卡的 Worker 返回 `{ insert }`：要放进输入框的包裹，chip 已核对是本
    /// 插件声明的、overrides 已过长度和路径校验。前端拿它调 `plugin_chat_chip_resolve`。
    pub insert: Option<PluginStarterInsert>,
}

/// 放入包裹的请求：`chip` 加上可选的覆盖内容（字段同 `PluginChatChipOverrides`）。
/// Worker 返回的 `insert` 按这个形状解析，多余字段整条拒绝。
#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PluginStarterInsert {
    pub chip: String,
    pub label: Option<String>,
    #[serde(rename = "ref")]
    pub reference: Option<String>,
    pub text: Option<String>,
    pub files: Option<Vec<String>>,
}
