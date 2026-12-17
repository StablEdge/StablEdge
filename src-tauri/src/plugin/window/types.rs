//! 插件窗口命令与事件的线上类型。label、token、nonce 都不出现在广播里。

#[cfg(feature = "gui")]
use serde::Deserialize;
use serde::Serialize;

#[cfg(feature = "gui")]
use crate::plugin::manifest::PluginWindowSize;
#[cfg(feature = "gui")]
use crate::plugin::registry::PluginRecord;
#[cfg(feature = "gui")]
use crate::plugin::workspace::PluginWindowSurfaceSession;

#[cfg(feature = "gui")]
use super::spec::PluginWindowCapabilities;

/// 窗口关闭原因，与 bridge 事件 `window.closed.reason` 一致。
#[derive(Debug, Clone, Copy, Serialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginWindowCloseReason {
    User,
    Plugin,
    Disabled,
    Logout,
}

/// `plugin_window_changed` 的状态。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, Copy, Serialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginWindowState {
    Opened,
    Closed,
    Focused,
    Blurred,
}

/// 宿主事件 `plugin_window_changed` 的 payload（广播，不含 label / token / nonce）。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct PluginWindowChangedPayload {
    pub handle: String,
    pub plugin_id: String,
    pub window_id: String,
    pub state: PluginWindowState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<PluginWindowCloseReason>,
}

/// `plugin_window_open` 请求。
///
/// - 插件窗口里的壳页转发：`plugin_id` 必须是该窗口自己的插件，`instance_id` 可省略；
/// - 工作区窗口里的面板转发：带上发起面板的 `instance_id`，宿主核对它属于 `plugin_id`；
/// - 宿主自己的入口（个人信息条菜单等）：省略 `instance_id`，只允许工作区窗口调用。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginWindowOpenRequest {
    pub plugin_id: String,
    pub window_id: String,
    #[serde(default)]
    #[specta(optional)]
    pub instance_id: Option<String>,
    pub user_activated: bool,
}

#[cfg(feature = "gui")]
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct PluginWindowOpenResult {
    pub window_handle: String,
    /// `single_instance` 时窗口已打开：只聚焦，返回旧 handle。
    pub reused: bool,
}

/// `plugin_window_close` / `plugin_window_focus` 的目标。
///
/// 插件窗口调用时 `window_handle` 省略表示自己；工作区窗口调用必须给 `window_handle`，
/// 代插件转发时再带上发起面板的 `instance_id`（省略即宿主自己的「插件窗口」列表）。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginWindowTargetRequest {
    #[serde(default)]
    #[specta(optional)]
    pub window_handle: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub instance_id: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub user_activated: Option<bool>,
}

/// `plugin_window_set_position`：相对显示器工作区左上角的逻辑像素。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginWindowPositionRequest {
    pub x: i32,
    pub y: i32,
    pub display: u32,
    #[serde(default)]
    #[specta(optional)]
    pub user_activated: Option<bool>,
}

/// `window.displays` 的一项：只给序号与工作区尺寸，不给坐标与鼠标位置。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, Serialize, specta::Type, PartialEq, Eq)]
pub struct PluginWindowDisplay {
    pub index: u32,
    pub width: u32,
    pub height: u32,
    pub primary: bool,
}

/// 壳页启动数据：只回给该窗口自己（按调用方 label 核对）。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct PluginWindowBootstrap {
    pub window_handle: String,
    pub plugin_id: String,
    pub window_id: String,
    pub workspace_id: String,
    pub title: String,
    pub session: PluginWindowSurfaceSession,
    pub capabilities: PluginWindowCapabilities,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub layout_id: Option<String>,
    /// 该插件第一次以「自定坐标」权限打开窗口：壳页应显示一次说明。
    pub position_notice: bool,
    /// 本窗口所属插件的注册表记录（只含这一个插件，与 `plugin_list` 列表项同型），
    /// 壳页据此做与侧栏一致的第一层能力校验。
    pub plugin: PluginRecord,
}

/// 「插件窗口」列表的一项（含隐藏任务栏项的窗口）。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct PluginWindowInfo {
    pub window_handle: String,
    pub plugin_id: String,
    pub window_id: String,
    pub title: String,
    pub taskbar: bool,
    pub always_on_top: bool,
}

/// `plugin_window_set_layout` 的返回：切换后的逻辑尺寸。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct PluginWindowLayoutResult {
    pub size: PluginWindowSize,
}
