//! W4 窗口间通信的线上类型（方案「W4 设计」）。
//!
//! 只在同一插件的 surface 之间转发；发送方身份（`from`）由宿主填写，插件无法伪造。

use serde::{Deserialize, Serialize};

/// 可收发消息的 surface 种类。`profile`（个人信息条）不嵌 iframe，不在此列。
///
/// 与 `generated/commands.ts` 的 `PluginSurfaceKind`（manifest `opens.kind`）不是一回事。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginMessageSurfaceKind {
    Workspace,
    Window,
    Page,
    Topbar,
    Editor,
}

/// `surface.post_message` 的目标：`all` 或某一种 surface。
/// `window` 另可带 `window_handle` 只发给一个窗口。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginSurfaceMessageTarget {
    All,
    Workspace,
    Window,
    Page,
    Topbar,
    Editor,
}

impl PluginSurfaceMessageTarget {
    /// 目标是否可能落在宿主工作区窗口（main / workspace-*）里的 surface 上。
    pub(crate) fn reaches_host_windows(self) -> bool {
        !matches!(self, Self::Window)
    }

    /// 目标是否可能落在插件独立窗口里的 surface 上。
    pub(crate) fn reaches_plugin_windows(self) -> bool {
        matches!(self, Self::All | Self::Window)
    }
}

/// `plugin_surface_post_message` 请求（由宿主前端代 iframe 里的插件转发）。
///
/// - `instance_id`：发送方 surface 的实例 id，宿主前端从已核对 nonce 的会话里取，插件给不了；
/// - `sender_kind`：发送方位置。插件窗口调用时宿主忽略它，强制为 `window` + 自己的 handle；
/// - `window_handle`：只在 `target = window` 时允许。
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginSurfacePostMessageRequest {
    pub instance_id: String,
    pub sender_kind: PluginMessageSurfaceKind,
    pub target: PluginSurfaceMessageTarget,
    #[serde(default)]
    #[specta(optional)]
    pub window_handle: Option<String>,
    pub data: serde_json::Value,
}

/// 发送方身份，原样成为 bridge 事件 `surface.message` 的 `from`。
#[derive(Debug, Clone, Serialize, specta::Type, PartialEq, Eq)]
pub struct PluginSurfaceMessageSender {
    pub surface_kind: PluginMessageSurfaceKind,
    /// 发送方是插件窗口时为该窗口的不透明 handle。
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub window_handle: Option<String>,
}

/// `plugin_surface_post_message` 的返回：宿主裁定的发送方身份。
/// 发送方前端用它给同一 webview 内的其他 surface 本地投递。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct PluginSurfacePostMessageResult {
    pub from: PluginSurfaceMessageSender,
}

/// 宿主事件 `plugin_surface_message` 的 payload：只用 `emit_to` 发给宿主工作区窗口
/// 与同插件的插件窗口，接收窗口的宿主前端再按 `plugin_id` / `target` 投递给 iframe。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct PluginSurfaceMessagePayload {
    pub plugin_id: String,
    pub target: PluginSurfaceMessageTarget,
    pub from: PluginSurfaceMessageSender,
    pub data: serde_json::Value,
}
