//! 终端版专注的选择小窗：终端在 TUI 里选，屏幕和窗口由宿主弹一个临时 WebviewWindow 来选
//! （`docs/tui/专注-桥协议草案.md`）。小窗直接复用图形版的选择器与屏蔽裁切编辑器
//! （`src/features/focus/pickWindow/FocusPickWindowShell.tsx`）。
//!
//! 流程：
//! 1. [`pick`] 登记一次选择（同一时间只允许一个，否则 [`PickError::Busy`]），隐藏建窗
//!    `focus-picker-<pick_id>`（[`window`]）。
//! 2. 小窗前端挂载后调 `focus_pick_bootstrap` 取初始选择与要排除的进程、窗口，宿主随即显示窗口；
//!    前端迟迟不调时宿主也会兜底显示。
//! 3. 用户点确定调 `focus_pick_submit`、按 Esc 调 `focus_pick_cancel`；宿主发完结果后关窗。
//! 4. 窗口被关掉（CloseRequested / Destroyed）而没提交按取消算；[`PICK_TIMEOUT`] 内没结果
//!    关窗并返回 [`PickError::Timeout`]。调用方的 future 被丢掉（桥连接断开）时同样关窗、注销。
//!
//! 宿主不写给用户看的文字：错误给文案键（[`PickError::message_key`]），目标的 `label` 由小窗
//! 按界面语言渲染好交回来。

mod normalize;
mod registry;
#[cfg(feature = "gui")]
mod window;

use std::collections::HashMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};
#[cfg(feature = "gui")]
use tauri::{AppHandle, Manager};

use super::capture::FocusTarget;
use super::region::FocusRegions;

pub(crate) use normalize::normalize_submission;
pub(crate) use registry::{request_of, settle};
#[cfg(feature = "gui")]
pub(crate) use window::{close as close_window, pick_id_of, reveal};

/// 一次选择最多等这么久（草案：10 分钟）。
pub const PICK_TIMEOUT_MINUTES: u64 = 10;
pub const PICK_TIMEOUT: Duration = Duration::from_secs(PICK_TIMEOUT_MINUTES * 60);

/// 显示器目标 key 的前缀：`display:<index>`。与前端 `focusTargets.ts::targetKey` 一致。
pub const DISPLAY_KEY_PREFIX: &str = "display:";
/// 窗口目标 key 的前缀：`window:<hwnd>`。
pub const WINDOW_KEY_PREFIX: &str = "window:";

/// 错误文案键（`src/i18n/locales/<lang>/tui.json` 的 `focus.pick.*`），由桥按客户端语言渲染。
pub const MESSAGE_KEY_UNAVAILABLE: &str = "tui:focus.pick.unavailable";
pub const MESSAGE_KEY_BUSY: &str = "tui:focus.pick.busy";
pub const MESSAGE_KEY_TIMEOUT: &str = "tui:focus.pick.timeout";
/// `tui:focus.pick.timeout` 的参数名：超时分钟数。
pub const MESSAGE_PARAM_MINUTES: &str = "minutes";

/// 一次选择的请求。
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct PickRequest {
    /// 打开时预先选中的目标与屏蔽裁切（`/focus edit` 用）；`None` = 从空白开始。
    pub initial: Option<PickInitial>,
    /// 这些进程的窗口不出现在候选里，提交了也丢掉（终端版的父进程链等，免得自己触发自己）。
    pub exclude_pids: Vec<u32>,
    /// 这些句柄的窗口同样不出现、提交了也丢掉（终端版所在的那扇顶层窗口；同进程的其他窗口照常可选）。
    pub exclude_hwnds: Vec<i64>,
}

/// 预先选中的目标。
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct PickInitial {
    pub targets: Vec<PickedTarget>,
    /// 目标 key → 屏蔽与裁切；没设的看整幅。
    pub regions: HashMap<String, FocusRegions>,
}

/// 选中的一个屏幕或窗口。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct PickedTarget {
    /// `display:<index>` 或 `window:<hwnd>`，宿主按 `target` 重算，不信前端给的值。
    pub key: String,
    pub target: FocusTarget,
    /// 给人看的名字，小窗按界面语言渲染：显示器「显示器 N · W×H」，窗口「应用名 · 窗口标题」。
    pub label: String,
    /// 窗口最小化时取不到画面（提交时宿主按当前窗口状态重填）。
    pub minimized: bool,
}

/// 一次选择的结果。序列化成桥协议的 `{status:"ok", targets, regions}` / `{status:"cancelled"}`。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum PickOutcome {
    #[serde(rename = "ok")]
    Picked {
        targets: Vec<PickedTarget>,
        regions: HashMap<String, FocusRegions>,
    },
    Cancelled,
}

/// 选不成的原因。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "detail", rename_all = "snake_case")]
pub enum PickError {
    /// 建不出小窗。内容是给日志看的技术原因，不给用户看（用户看 [`Self::message_key`]）。
    Unavailable(String),
    /// 已经有一个选择在进行。
    Busy,
    /// [`PICK_TIMEOUT`] 内没提交也没取消。
    Timeout,
}

// 文案键由 runner 分支的桥方法渲染，合并前只有单测用到。
#[allow(dead_code)]
impl PickError {
    /// 给用户看的文案键（带命名空间），见 `tui.json` 的 `focus.pick.*`。
    pub fn message_key(&self) -> &'static str {
        match self {
            Self::Unavailable(_) => MESSAGE_KEY_UNAVAILABLE,
            Self::Busy => MESSAGE_KEY_BUSY,
            Self::Timeout => MESSAGE_KEY_TIMEOUT,
        }
    }

    /// 文案键的参数。
    pub fn message_params(&self) -> Vec<(&'static str, String)> {
        match self {
            Self::Timeout => vec![(MESSAGE_PARAM_MINUTES, PICK_TIMEOUT_MINUTES.to_string())],
            Self::Unavailable(_) | Self::Busy => Vec::new(),
        }
    }
}

/// 只给日志用（英文、不进界面）。
impl std::fmt::Display for PickError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unavailable(reason) => write!(f, "focus picker window unavailable: {reason}"),
            Self::Busy => f.write_str("another focus pick is in progress"),
            Self::Timeout => write!(
                f,
                "focus pick timed out after {PICK_TIMEOUT_MINUTES} minutes"
            ),
        }
    }
}

impl std::error::Error for PickError {}

/// 目标的稳定 key：`display:<index>` / `window:<hwnd>` / `portal:<id>`。
pub fn target_key(target: &FocusTarget) -> String {
    match target {
        FocusTarget::Display { index } => format!("{DISPLAY_KEY_PREFIX}{index}"),
        FocusTarget::Window { hwnd } => format!("{WINDOW_KEY_PREFIX}{hwnd}"),
        FocusTarget::Portal { id } => format!("portal:{id}"),
    }
}

/// 弹小窗让用户选屏幕和窗口，提交或取消后才返回。
///
/// 只能在异步上下文里调（Windows 上在主线程同步建 WebView 窗口会死锁）。
/// 小窗只有图形宿主建得出：原生句柄现取，取不到按 [`PickError::Unavailable`] 报（方案 C 1c）。
// 调用方是 `tui_bridge` 的专注 runner（并行分支），合并前这里还没有调用点。
#[cfg(feature = "gui")]
#[allow(dead_code)]
pub async fn pick(req: PickRequest) -> Result<PickOutcome, PickError> {
    let app = &crate::host::gui::app_handle().map_err(|reason| {
        tracing::debug!(%reason, "no gui app handle; focus picker window skipped");
        PickError::Unavailable(reason)
    })?;
    let pick_id = uuid::Uuid::new_v4().simple().to_string();
    let outcome = registry::register(&pick_id, req)?;
    // 之后不论怎么返回（含 future 被丢掉）都注销并关窗。
    let _cleanup = PickCleanup {
        app: app.clone(),
        pick_id: pick_id.clone(),
    };
    window::open(app, &pick_id).map_err(|reason| {
        tracing::warn!(%reason, "focus picker window build failed");
        PickError::Unavailable(reason)
    })?;
    match tokio::time::timeout(PICK_TIMEOUT, outcome).await {
        Ok(Ok(outcome)) => Ok(outcome),
        // 发送端没发就没了：按取消算。
        Ok(Err(_)) => Ok(PickOutcome::Cancelled),
        Err(_) => {
            tracing::info!(%pick_id, "focus pick timed out");
            Err(PickError::Timeout)
        }
    }
}

/// 能不能弹小窗。
///
/// 判断依据：宿主是完整的 Tauri 应用，`tauri.conf.json` 的主窗口在任何模式下都会建（无窗口 /
/// 内嵌宿主只是不显示它），所以「至少有一个窗口在」就说明 WebView 运行时已就绪、
/// `WebviewWindowBuilder` 这条路可用。真建窗失败时 [`pick`] 返回 [`PickError::Unavailable`]。
/// 按 `windows()` 数：主窗口挂着浏览器标签时 `WebviewWindow` 枚举会漏掉它。
/// 原生句柄现取；取不到（没有图形宿主）就是弹不了（方案 C 1c）。小窗和本函数只在
/// `gui` 特性下编译（第 2 步）。
#[cfg(feature = "gui")]
#[allow(dead_code)]
pub fn picker_window_available() -> bool {
    match crate::host::gui::app_handle() {
        Ok(app) => !app.windows().is_empty(),
        Err(reason) => {
            tracing::debug!(%reason, "no gui app handle; focus picker window unavailable");
            false
        }
    }
}

#[cfg(feature = "gui")]
#[allow(dead_code)]
struct PickCleanup {
    app: AppHandle,
    pick_id: String,
}

#[cfg(feature = "gui")]
impl Drop for PickCleanup {
    fn drop(&mut self) {
        registry::forget(&self.pick_id);
        window::close(&self.app, &self.pick_id);
    }
}

#[cfg(test)]
#[path = "pick_window/tests.rs"]
mod tests;
