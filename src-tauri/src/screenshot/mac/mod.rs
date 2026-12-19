//! 截图功能的 macOS 实现（mac 分支，保护清单 §70 / §71）。对外函数与 [`super::unsupported`] /
//! `win` 一一对应，命令层不用分平台。
//!
//! - 框选：原生覆盖层（AppKit 窗口 + CoreGraphics 绘制，不起 WebView），行为、外观、标注工具
//!   全部由平台无关的 [`crate::screenshot::engine`] 决定，和 Windows 原生覆盖层同一套，见 [`overlay`]；
//!   所以旧 WebView 框选窗口的 `overlay_*` 命令在 mac 上一律不支持。
//! - 快捷键：Carbon `RegisterEventHotKey`，见 [`hotkey`]。
//! - 设置存储、结果校验、事件广播、藏窗与快捷键状态机都是平台无关的，直接用 `win/` 下的同一份文件
//!   （`#[path]` 引入，不复制），行为与 Windows 一致。

mod capture;
// 同一份文件里还有 Windows WebView 覆盖层的常量，mac 用不到。
#[allow(dead_code)]
#[path = "../win/constants.rs"]
mod constants;
mod flow;
#[path = "../win/hide.rs"]
mod hide;
pub(crate) mod hotkey;
#[path = "../win/notify.rs"]
mod notify;
mod overlay;
#[path = "../win/result.rs"]
mod result;
mod session;
#[path = "../win/settings.rs"]
mod settings;
mod start;

pub(crate) use start::start;

use tauri::{AppHandle, Webview};

use crate::commands::error::CommandResult;
use crate::ipc::constants::windows::MAIN;
use crate::screenshot::codes::{fail, unsupported, SCREENSHOT_HOTKEY_INVALID};
use crate::screenshot::types::{
    ScreenshotOverlayBootstrap, ScreenshotSettings, ScreenshotSettingsPatch,
};
use crate::state::AppState;

/// 三项设置与快捷键当前的注册状态。
pub(crate) async fn settings_get(
    app: &AppHandle,
    state: &AppState,
) -> CommandResult<ScreenshotSettings> {
    let stored = settings::load(&state.user_root())?;
    let (_, hotkey_state) = hotkey::snapshot(app).await?;
    let hotkey = hotkey::accelerator::normalize(&stored.hotkey).unwrap_or(stored.hotkey);
    Ok(ScreenshotSettings {
        hotkey,
        hide_window: stored.hide_window,
        auto_send: stored.auto_send,
        hotkey_state,
    })
}

/// 改设置：带了快捷键时先向系统注册新键，注册成功且落库成功才算改成；只改开关时直接落库。
pub(crate) async fn settings_set(
    app: &AppHandle,
    state: &AppState,
    patch: ScreenshotSettingsPatch,
) -> CommandResult<ScreenshotSettings> {
    let user_root = state.user_root();
    let current = settings::load(&user_root)?;
    let next = settings::Stored {
        hotkey: current.hotkey.clone(),
        hide_window: patch.hide_window.unwrap_or(current.hide_window),
        auto_send: patch.auto_send.unwrap_or(current.auto_send),
    };
    match patch.hotkey.as_deref() {
        None => settings::save(&user_root, &next)?,
        Some(raw) => {
            let hotkey = hotkey::accelerator::normalize(raw)
                .map_err(|_| fail(SCREENSHOT_HOTKEY_INVALID, "快捷键不合规则"))?;
            let next = settings::Stored {
                hotkey: hotkey.clone(),
                ..next
            };
            hotkey::change(app, hotkey, || settings::save(&user_root, &next)).await?;
        }
    }
    settings_get(app, state).await
}

/// 录制改键时暂停 / 恢复快捷键。
pub(crate) async fn hotkey_suspend(app: &AppHandle, suspended: bool) -> CommandResult<()> {
    hotkey::suspend(app, suspended).await
}

/// 目标窗口取结果：只给目标窗口、只给一次；调用方不对时不消费。
pub(crate) fn result_take(caller_label: &str, session_id: &str) -> CommandResult<Vec<u8>> {
    flow::take_result(caller_label, session_id)
}

// ---- 旧 WebView 框选窗口的命令：mac 用原生覆盖层，没有这种窗口 ----

pub(crate) fn overlay_bootstrap(
    _app: &AppHandle,
    _webview: &Webview,
    _channel: &str,
) -> CommandResult<ScreenshotOverlayBootstrap> {
    Err(unsupported())
}

pub(crate) fn overlay_frame(_app: &AppHandle, _label: &str) -> CommandResult<Vec<u8>> {
    Err(unsupported())
}

pub(crate) fn overlay_ready(_app: &AppHandle, _label: &str) -> CommandResult<()> {
    Err(unsupported())
}

pub(crate) fn overlay_claim(_app: &AppHandle, _label: &str) -> CommandResult<()> {
    Err(unsupported())
}

pub(crate) fn overlay_commit(_app: &AppHandle, _label: &str, _png: Vec<u8>) -> CommandResult<()> {
    Err(unsupported())
}

pub(crate) fn overlay_cancel(_app: &AppHandle, _label: &str) -> CommandResult<()> {
    Err(unsupported())
}

/// 账号作用域就绪（启动、登录、切换账号）：按该账号存的快捷键注册；没登录则注销。
pub(crate) async fn on_account_scope_ready(app: &AppHandle, state: &AppState) {
    let signed_in = state.auth.load_active_identity().ok().flatten().is_some();
    if !signed_in {
        hotkey::clear(app).await;
        return;
    }
    let stored = settings::load_or_default(&state.user_root());
    hotkey::apply_account(app, state.user_hash(), stored.hotkey).await;
}

/// 退出登录：注销快捷键。
pub(crate) async fn on_signed_out(app: &AppHandle) {
    hotkey::clear(app).await;
}

/// 快捷键按下（主线程上调用）：截图，结果送主窗口。
pub(crate) fn on_hotkey(app: &AppHandle) {
    let app = app.clone();
    crate::runtime::spawn_background(async move {
        if let Err(error) = start(&app, MAIN).await {
            tracing::warn!(code = %error.code, "screenshot from hotkey not started");
        }
    });
}
