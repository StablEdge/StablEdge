//! manifest v3 顶部栏状态项（`contributions.topbar_items`）。从 `types.rs` 按职责拆出。

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum PluginTopbarSide {
    Left,
    Center,
    Right,
    Full,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginTopbarContribution {
    pub id: String,
    pub side: PluginTopbarSide,
    /// Worker 尚未返回或不可用时的短文本。
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tooltip: Option<String>,
    #[serde(default)]
    pub priority: i32,
    /// 点击后打开同一清单声明的 workspace。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
    /// 动态状态提供者；worker/method 必须同时出现或同时省略。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worker: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub method: Option<String>,
    /// 可选 sandbox surface。简单插件只需一个 UI 入口；需要后台计算时再附加
    /// worker。宿主只加载验签 files 中的 payload/ui 资源。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entrypoint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bridge_version: Option<String>,
    #[serde(default = "default_topbar_min_width")]
    pub min_width: u16,
    #[serde(default = "default_topbar_max_width")]
    pub max_width: u16,
    #[serde(default = "default_topbar_refresh_seconds")]
    pub refresh_seconds: u32,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub connect: Vec<String>,
}

pub(super) fn default_topbar_refresh_seconds() -> u32 {
    15
}

fn default_topbar_min_width() -> u16 {
    48
}

fn default_topbar_max_width() -> u16 {
    280
}
