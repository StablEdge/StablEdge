//! manifest v3 新对话示例卡：`contributions.starter_cards` 与 `contributions.starter_provider`。
//!
//! 可选字段一律 `Option` + 缺省不序列化，不补默认值：签名字节与作者写的原文一致，
//! `scripts/plugin-manifest-contributions.mjs` 只需去掉 null。默认值在运行时取
//! （见 [`PluginStarterCardContribution::action_or_default`] 等）。

use serde::{Deserialize, Serialize};

use super::limits::{STARTER_VIEW_DEFAULT_HEIGHT, STARTER_VIEW_DEFAULT_WIDTH};
use super::surface_types::PluginWindowSize;

/// 点击示例卡的效果。`send` 要求已授予 `agent.trigger`，未授予时宿主降级为 `fill`。
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginStarterAction {
    /// 填进输入框，由用户决定发不发。
    #[default]
    Fill,
    /// 直接发送，消息上方标「由插件「X」发起」。
    Send,
    /// 调同一清单声明的 Worker 的 `starter.*` 方法。
    Invoke,
    /// 把 `chip` 指向的对话包裹放进输入框（0.4.6），不调 Worker。
    Insert,
}

/// 背景图的对齐位置；铺法固定 cover。
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginStarterBackgroundPosition {
    #[default]
    Center,
    Top,
    Bottom,
    Left,
    Right,
}

/// 线性渐变：宿主自己拼 CSS，不接受插件写 CSS 串（排除 `url()`、`var()` 之类的注入）。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PluginStarterGradient {
    /// 角度，0～359。
    pub angle: u16,
    /// 2～3 个 `#RRGGBB` 色标，等距分布。
    pub stops: Vec<String>,
}

/// 一套背景（浅色或深色）。外部标签枚举：JSON 上只能写 `image` / `gradient` / `color`
/// 其中一个键，多写或不写都解析失败，三选一由结构本身保证。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginStarterBackgroundLayer {
    /// 包内相对路径（`payload/` 开头、在签名 `files` 里）；只收 PNG / JPEG / WebP 静态图。
    Image(String),
    Gradient(PluginStarterGradient),
    /// `#RRGGBB`。
    Color(String),
}

impl PluginStarterBackgroundLayer {
    pub fn image_path(&self) -> Option<&str> {
        match self {
            Self::Image(path) => Some(path.as_str()),
            Self::Gradient(_) | Self::Color(_) => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PluginStarterBackground {
    pub light: PluginStarterBackgroundLayer,
    /// 没给就用 `light`，由宿主压暗后再盖深色遮罩。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub dark: Option<PluginStarterBackgroundLayer>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub position: Option<PluginStarterBackgroundPosition>,
}

impl PluginStarterBackground {
    pub fn layers(&self) -> impl Iterator<Item = &PluginStarterBackgroundLayer> {
        std::iter::once(&self.light).chain(self.dark.as_ref())
    }
}

/// 示例卡的「查看」浮层（0.4.6）：用户点卡上的查看按钮，主窗口在卡片上方弹出浮层，用沙箱
/// iframe 加载本插件的 `workspace`。`ref` 原样经 `bridge.ready.initial_context.starter_view`
/// 交给页面，宿主不解读。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PluginStarterCardView {
    /// 本清单 `workspaces[].id`。
    pub workspace: String,
    /// 按钮文字，缺省由宿主用通用文案。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub label: Option<String>,
    /// 包内图标（`payload/` 下、在签名 `files` 里，规则同背景图）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub icon: Option<String>,
    #[serde(rename = "ref", default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub reference: Option<String>,
    /// 浮层尺寸（逻辑像素），缺省见 [`Self::size_or_default`]。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub size: Option<PluginWindowSize>,
}

impl PluginStarterCardView {
    pub fn size_or_default(&self) -> PluginWindowSize {
        self.size.unwrap_or(PluginWindowSize {
            width: STARTER_VIEW_DEFAULT_WIDTH,
            height: STARTER_VIEW_DEFAULT_HEIGHT,
        })
    }
}

/// 一张静态示例卡。纯文本，不支持 HTML 和链接；长度上限见 `limits`。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginStarterCardContribution {
    pub id: String,
    pub label: String,
    /// 填入 / 发送的正文，缺省用 `label`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub action: Option<PluginStarterAction>,
    /// `action = invoke` 时必填，且只在这时允许出现。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub worker: Option<String>,
    /// 必须以 `starter.` 开头。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub method: Option<String>,
    /// 只决定本插件几张卡之间的先后，大的在前；插件之间的先后由宿主定。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub priority: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub background: Option<PluginStarterBackground>,
    /// `action = insert` 时必填（本清单 `chat_chips[].id`），且只在这时允许出现。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub chip: Option<String>,
    /// 卡上的「查看」按钮（0.4.6）。动态卡这一项不合规时只丢它，卡照常显示。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub view: Option<PluginStarterCardView>,
}

impl PluginStarterCardContribution {
    pub fn action_or_default(&self) -> PluginStarterAction {
        self.action.unwrap_or_default()
    }

    pub fn has_background_image(&self) -> bool {
        self.background.as_ref().is_some_and(|background| {
            background
                .layers()
                .any(|layer| layer.image_path().is_some())
        })
    }
}

/// 动态示例卡提供者：宿主按 `refresh_seconds` 调 `worker.method`（`starter.list`），
/// 只传 `locale`，不传对话内容。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginStarterProviderContribution {
    pub worker: String,
    pub method: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub refresh_seconds: Option<u32>,
}

/// `i18n.languages[].starter_cards.<id>`。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginI18nStarterCard {
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub prompt: Option<String>,
    /// 「查看」按钮的文字，缺省回退到清单 `view.label`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub view_label: Option<String>,
}
