//! 编辑工作区浏览器标签域（`browser_tab_*`）的宿主侧 command。
//!
//! 本域承载“编辑工作区里内嵌 Chromium/WebView 浏览器标签”的生命周期：把
//! 额外 WebView 作为主窗口（label = [`crate::ipc::constants::windows::MAIN`]）
//! 的子视图内嵌（Tauri 2 `unstable` 的 `Window::add_child`），切换标签时只
//! show/hide 不销毁，从而保留页面 DOM / JS / 滚动 / 输入状态。
//!
//! 设计与边界（详见 `docs/archive/review-logs/2026-06/2026-06-05-editor-chromium-tabs.md`）：
//!
//! - **进程边界**：浏览器标签的创建 / 重定位 / 可见性 / 导航 / 销毁全部由本
//!   域命令收口，前端只下发 `tab_id` + 逻辑像素 bounds + URL，不直接操作
//!   WebView 句柄。
//! - **安全隔离**：内嵌 WebView 只允许加载 [`constants::ALLOWED_URL_SCHEMES`] 内的
//!   scheme（远端 `http`/`https`、opaque `data`/`about`、以及**受工作区 scope
//!   约束**的本地 `file`）。`file:` 的目标路径必须经
//!   [`FileSecurityGuard::validate_path`] 校验落在活动工作区内，本地 HTML 预览
//!   传真实绝对地址而非 data URL；工作区外路径一律拒绝。通过校验的 `file:` 在宿主侧
//!   升级为 `stabledge-preview` 协议 URL（`preview_protocol` / `preview_nav`），让 ES module
//!   与 `fetch` 可用；发给前端的 URL 再映射回 `file://`。
//!   `capabilities/default.json` 不含 `remote` 段，故这些页面不继承主 webview
//!   的 Tauri IPC——外部网页拿不到任何 `#[tauri::command]`。
//!
//! [`FileSecurityGuard::validate_path`]: crate::security::FileSecurityGuard::validate_path
//! - **错误码集中**：统一 [`codes::OP_FAILED`] = `BROWSER_TAB_OP_FAILED`，
//!   `message` 带 `<op>: <reason>` 便于日志定位。
//! - **可观测**：创建 / 导航 / 销毁打结构化日志，URL 经内部 `redact_url` 脱敏
//!   （只留 scheme + host[:port]，丢弃 path/query/data 正文）；导航、新窗口、创建与文档
//!   响应的诊断日志见 `nav_log` / `nav_cdp`（保留路径，查询参数只记名字，不记 Cookie 值）。
//! - **窗口 label 真相源**：WebView label 一律走
//!   [`crate::ipc::constants::windows::browser_tab_label`]，不在本模块手写前缀。
//!
//! `unstable` 多 WebView 的已知粗糙点（白屏 / resize 抖动，见 Cargo.toml 注释）
//! 由前端的 bounds 跟踪 + 重试承接；本域命令对“WebView 不存在”一律幂等成功
//! （冷标签被回收后前端仍可安全发 set_bounds / navigate / close）。

#[cfg(feature = "gui")]
mod agent_stop;
#[cfg(feature = "gui")]
mod constants;
#[cfg(feature = "gui")]
mod create;
#[cfg(feature = "gui")]
mod favicon;
#[cfg(feature = "gui")]
mod helpers;
#[cfg(feature = "gui")]
mod lifecycle;
#[cfg(feature = "gui")]
mod nav_cdp;
#[cfg(feature = "gui")]
mod nav_log;
#[cfg(feature = "gui")]
mod page_background;
#[cfg(feature = "gui")]
mod preview_nav;
// 预览协议的读文件与大小策略也被 `html_preview::serve`、云盘预览复用，纯终端保留。
pub(crate) mod preview_protocol;
#[cfg(feature = "gui")]
mod reload;
#[cfg(feature = "gui")]
mod shared_browser;
#[cfg(feature = "gui")]
mod user_zoom;

use serde::Deserialize;
use specta::Type;

#[cfg(feature = "gui")]
pub use agent_stop::{__cmd__browser_tab_agent_stop, browser_tab_agent_stop};
#[cfg(feature = "gui")]
pub use create::{__cmd__browser_tab_create, browser_tab_create};
#[cfg(feature = "gui")]
pub use favicon::{__cmd__browser_tab_fetch_favicon, browser_tab_fetch_favicon};
#[cfg(feature = "gui")]
pub use lifecycle::{
    __cmd__browser_tab_capture_preview, __cmd__browser_tab_close, __cmd__browser_tab_go_back,
    __cmd__browser_tab_go_forward, __cmd__browser_tab_navigate, __cmd__browser_tab_open_external,
    __cmd__browser_tab_reconcile, __cmd__browser_tab_set_bounds, __cmd__browser_tab_set_theme,
    __cmd__browser_tab_set_visible, __cmd__browser_tab_set_zoom, browser_tab_capture_preview,
    browser_tab_close, browser_tab_go_back, browser_tab_go_forward, browser_tab_navigate,
    browser_tab_open_external, browser_tab_reconcile, browser_tab_set_bounds,
    browser_tab_set_theme, browser_tab_set_visible, browser_tab_set_zoom,
};
// 以下只给 codegen 的 `collect_commands!` 用（G5 起 tauri_specta 只在 codegen 下编）。
#[cfg(feature = "codegen")]
pub use agent_stop::__specta__fn__browser_tab_agent_stop;
#[cfg(feature = "codegen")]
pub use create::__specta__fn__browser_tab_create;
#[cfg(feature = "codegen")]
pub use favicon::__specta__fn__browser_tab_fetch_favicon;
#[cfg(feature = "codegen")]
pub use lifecycle::{
    __specta__fn__browser_tab_capture_preview, __specta__fn__browser_tab_close,
    __specta__fn__browser_tab_go_back, __specta__fn__browser_tab_go_forward,
    __specta__fn__browser_tab_navigate, __specta__fn__browser_tab_open_external,
    __specta__fn__browser_tab_reconcile, __specta__fn__browser_tab_set_bounds,
    __specta__fn__browser_tab_set_theme, __specta__fn__browser_tab_set_visible,
    __specta__fn__browser_tab_set_zoom,
};
#[cfg(feature = "codegen")]
pub use shared_browser::__specta__fn__browser_tab_open_shared_browser;
#[cfg(feature = "gui")]
pub use shared_browser::{__cmd__browser_tab_open_shared_browser, browser_tab_open_shared_browser};

/// `browser_tab` 域的 `SerializableError.code` 常量。
///
/// 与前端 `src/platform/errorCodes.ts::ERROR_CODE.BROWSER_TAB_OP_FAILED`
/// 必须一一对齐。
pub mod codes {
    /// 所有 `browser_tab_*` 命令的统一失败 code。
    pub const OP_FAILED: &str = "BROWSER_TAB_OP_FAILED";
}

/// 浏览器标签内嵌 WebView 在主窗口内的**物理像素**布局。
///
/// 前端在测量处用自身 `devicePixelRatio` 把 `getBoundingClientRect()` 的 CSS
/// 像素换算为物理像素后下发（相对主 webview 视口左上角；主窗口
/// `decorations=false`，主 webview 铺满窗口，故视口原点即窗口客户区原点）。
/// 宿主**不再**二次乘 `scale_factor()`——双比例源（WebView2 DPR vs winit
/// scale）在部分设备（文本缩放 / 混合 DPI 多屏）上不一致，曾导致内嵌浏览器
/// 大面积偏移。
#[derive(Debug, Clone, Copy, Deserialize, Type)]
pub struct BrowserTabBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[cfg(all(test, feature = "gui"))]
mod nav_log_tests;
#[cfg(all(test, feature = "gui"))]
mod nav_tests;
#[cfg(all(test, feature = "gui"))]
mod preview_nav_tests;
#[cfg(all(test, feature = "gui"))]
mod tests;
