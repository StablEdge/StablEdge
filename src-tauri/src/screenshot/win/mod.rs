//! 截图功能的 Windows 实现。对外函数与 [`super::unsupported`] 一一对应，命令层
//! （`commands::screenshot`）只做取参与鉴权，逻辑都在这里。

mod constants;
mod flow;
mod hide;
mod hotkey;
mod native;
mod notify;
mod overlay;
mod result;
mod session;
mod settings;
mod start;

use std::str::FromStr;

use tauri::ipc::JavaScriptChannelId;
use tauri::{AppHandle, Webview};

use crate::commands::error::CommandResult;
use crate::ipc::constants::windows::MAIN;
use crate::screenshot::codes::{fail, SCREENSHOT_HOTKEY_INVALID, SCREENSHOT_OVERLAY_FAILED};
use crate::screenshot::types::{
    ScreenshotOverlayBootstrap, ScreenshotSettings, ScreenshotSettingsPatch, ScreenshotStartResult,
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

/// 改设置。带了快捷键时先向系统注册新键，注册成功且落库成功才算改成（旧键随后注销）；
/// 只改开关时直接落库。调用方（命令层）已经核过账号作用域。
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

/// 开始截图，结果送回 `origin_label`。
pub(crate) async fn start(
    app: &AppHandle,
    origin_label: &str,
) -> CommandResult<ScreenshotStartResult> {
    start::start(app, origin_label).await
}

/// 目标窗口取结果 PNG。
pub(crate) fn result_take(caller_label: &str, session_id: &str) -> CommandResult<Vec<u8>> {
    flow::take_result(caller_label, session_id)
}

/// 框选窗口挂载：取初始数据，交来 `overlay_active` 的事件通道。
pub(crate) fn overlay_bootstrap(
    app: &AppHandle,
    webview: &Webview,
    channel: &str,
) -> CommandResult<ScreenshotOverlayBootstrap> {
    let channel = JavaScriptChannelId::from_str(channel)
        .map_err(|_| {
            fail(
                SCREENSHOT_OVERLAY_FAILED,
                "invalid screenshot event channel",
            )
        })?
        .channel_on(webview.clone());
    flow::bootstrap(app, webview.label(), channel)
}

pub(crate) fn overlay_frame(app: &AppHandle, label: &str) -> CommandResult<Vec<u8>> {
    flow::frame(app, label)
}

pub(crate) fn overlay_ready(app: &AppHandle, label: &str) -> CommandResult<()> {
    flow::ready(app, label)
}

pub(crate) fn overlay_claim(app: &AppHandle, label: &str) -> CommandResult<()> {
    flow::claim(app, label)
}

pub(crate) fn overlay_commit(app: &AppHandle, label: &str, png: Vec<u8>) -> CommandResult<()> {
    flow::commit(app, label, png)
}

pub(crate) fn overlay_cancel(app: &AppHandle, label: &str) -> CommandResult<()> {
    flow::cancel(app, label)
}

/// 账号作用域就绪（启动、登录、切换账号）：按该账号存的快捷键注册；没登录则注销。
#[cfg_attr(feature = "me", allow(dead_code))]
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
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) async fn on_signed_out(app: &AppHandle) {
    hotkey::clear(app).await;
}

/// 快捷键按下（快捷键线程上调用）：截图，结果送主窗口。
pub(crate) fn on_hotkey(app: &AppHandle) {
    let app = app.clone();
    crate::runtime::spawn_background(async move {
        if let Err(error) = start::start(&app, MAIN).await {
            tracing::warn!(code = %error.code, "screenshot from hotkey not started");
        }
    });
}
