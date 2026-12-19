//! 输入框截图（0.4.6）：全局快捷键或输入框按钮触发，每块显示器一个框选窗口，选区 PNG
//! 暂存后只送给目标窗口。只有 Windows 图形版有；其他平台的命令一律返回
//! `SCREENSHOT_UNSUPPORTED`，命令签名照样生成。
//!
//! 取帧沿用 [`crate::screen_capture`]（`monitors()` / `capture(index)`），不另起一套。

mod codes;
// 0.4.7 原生覆盖层的平台无关核心；目前只有 Windows 接上，Linux 后端在 linux/gui 线接。
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
mod engine;
mod theme;
mod types;

pub(crate) use theme::note_theme_dark;

#[cfg(target_os = "windows")]
mod win;
#[cfg(target_os = "windows")]
use win as imp;

// macOS：系统 `screencapture` 框选 + Carbon 快捷键（mac 分支，保护清单 §70）。
#[cfg(target_os = "macos")]
mod mac;
#[cfg(target_os = "macos")]
use mac as imp;
// 复用的 `win/hotkey/manager_tests.rs` 按 `screenshot::win::hotkey` 引用解析器。
#[cfg(all(test, target_os = "macos"))]
use mac as win;

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
mod unsupported;
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
use unsupported as imp;

/// 只给 codegen 登记类型用。
#[cfg(feature = "codegen")]
pub use types::ScreenshotEvent;
pub use types::{
    ScreenshotBytes, ScreenshotOverlayBootstrap, ScreenshotRawBody, ScreenshotSettings,
    ScreenshotSettingsPatch, ScreenshotStartResult,
};

#[cfg_attr(feature = "me", allow(unused_imports))]
pub(crate) use imp::{
    hotkey_suspend, on_account_scope_ready, on_signed_out, overlay_bootstrap, overlay_cancel,
    overlay_claim, overlay_commit, overlay_frame, overlay_ready, result_take, settings_get,
    settings_set, start,
};
