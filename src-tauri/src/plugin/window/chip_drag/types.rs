//! 插件包裹跨窗口拖拽的线上类型。
//!
//! 坐标一律由宿主读系统光标算出，请求里不收坐标；窗口与插件身份由宿主按调用方 label 与会话填写。

use serde::{Deserialize, Serialize};

/// 视口坐标（CSS 逻辑像素，原点在窗口客户区左上角）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct PluginChipDragPoint {
    pub x: f64,
    pub y: f64,
}

/// `plugin_chip_drag_poll`：插件窗口壳页每帧问一次宿主「光标现在在哪」。
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginChipDragPollRequest {
    pub instance_id: String,
    pub drag_id: String,
}

/// 一次轮询的结论。
///
/// - `over_self`：光标在发起拖拽的插件窗口上（且没被别的窗口盖住）时，是它的视口坐标，
///   壳页据此画预览；否则为 `None`，壳页隐藏预览；
/// - `over_main`：光标下最上层的根窗口是主窗口；此时宿主已把坐标投给主窗口画预览；
/// - `primary_down` / `escape_down`：系统主键（已按左右键互换折算）与 Esc 当前是否按着。
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct PluginChipDragPollResult {
    pub over_self: Option<PluginChipDragPoint>,
    pub over_main: bool,
    pub primary_down: bool,
    pub escape_down: bool,
}

/// 壳页能发的两种信号。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum PluginChipDragSignal {
    /// 取消：Esc、窗口失焦、插件取消、中继失败、读不到光标、壳页卸载。
    Cancel,
    /// 壳页轮询看到系统主键松开：由宿主确认真松手后，按宿主读到的光标落下
    /// （在主窗口内交主窗口插入，否则取消）。插件 iframe 收不到 iframe 外的 pointerup，
    /// 所以不靠插件发 end；插件的 end 仍接受，两者谁先到算谁。
    Release,
}

/// `plugin_chip_drag_signal`。`reason` 只作日志与主窗口统计用，须是短代码式字符串。
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginChipDragSignalRequest {
    pub instance_id: String,
    pub drag_id: String,
    pub signal: PluginChipDragSignal,
    #[serde(default)]
    #[specta(optional)]
    pub reason: Option<String>,
}

/// `delivered`：会话对得上、已处理；会话已结束（被 end / 另一信号 / 超时抢先）时为 `false`
/// （幂等，不报错）。
///
/// `inserted`：只有 `release` 落在主窗口内、主窗口应答已插入时为 `true`；`cancel`、松手在主窗口外、
/// `delivered: false` 时都为 `false`。壳页用它完成插件 `startChipDrag` 的 Promise。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct PluginChipDragSignalResult {
    pub delivered: bool,
    pub inserted: bool,
}

/// 宿主 → 主窗口的信号种类。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum PluginChipDragWindowSignalKind {
    /// 光标位置；`point` 为 `None` 表示不在主窗口内（撤高亮、不画预览）。
    Move,
    Cancel,
}

/// 宿主事件 `plugin_chip_drag_window_signal` 的 payload：只 `emit_to` 主窗口，不要应答。
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct PluginChipDragWindowSignalPayload {
    pub kind: PluginChipDragWindowSignalKind,
    pub drag_id: String,
    pub instance_id: String,
    pub plugin_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub point: Option<PluginChipDragPoint>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub reason: Option<String>,
}
