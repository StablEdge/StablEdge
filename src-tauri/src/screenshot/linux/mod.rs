//! 截图功能的 Linux 实现（0.4.6-1，用户 12-03 定图形版要带）。对外函数与 [`super::unsupported`]、
//! Windows 的 `win` 一一对应，命令层不分平台。
//!
//! 框选交给系统：xdg-desktop-portal 的 Screenshot（`interactive=true`），X11 与 Wayland 同一条路，
//! 见 [`portal`]。所以 Linux 上没有我们自己的覆盖层（engine/ 的标注、马赛克），`overlay_*` 命令一律
//! `SCREENSHOT_UNSUPPORTED`；全局快捷键 Wayland 上没有稳定的注册方式，状态一律 `Unsupported`、不注册，
//! 前端据此不显示快捷键设置。

mod book;
mod portal;
mod session;

// 下面几份源文件不调 Windows API，和 Windows 共用同一份（不复制、不改）；Linux 只用到其中一部分，
// 所以放开 dead_code。0.4.7 上提到 screenshot/common/ 时换掉这几行。
#[allow(dead_code)]
#[path = "../win/constants.rs"]
mod constants;
#[allow(dead_code)]
#[path = "../win/hide.rs"]
mod hide;
#[allow(dead_code)]
#[path = "../win/notify.rs"]
mod notify;
#[allow(dead_code)]
#[path = "../win/result.rs"]
mod result;
#[allow(dead_code)]
#[path = "../win/settings.rs"]
mod settings;

use tauri::{AppHandle, Webview};

use crate::commands::error::CommandResult;
use crate::screenshot::codes::{fail, unsupported, SCREENSHOT_UNSUPPORTED};
use crate::screenshot::types::{
    ScreenshotHotkeyState, ScreenshotOverlayBootstrap, ScreenshotSettings, ScreenshotSettingsPatch,
    ScreenshotStartResult,
};
use crate::state::AppState;

/// 改快捷键时的说明（前端在 `Unsupported` 时不显示快捷键设置，正常走不到）。
const HOTKEY_UNSUPPORTED: &str = "global screenshot hotkey is not available on Linux";

/// 两项开关与快捷键状态（Linux 一律 `Unsupported`）。
pub(crate) async fn settings_get(
    _app: &AppHandle,
    state: &AppState,
) -> CommandResult<ScreenshotSettings> {
    let stored = settings::load(&state.user_root())?;
    Ok(ScreenshotSettings {
        hotkey: stored.hotkey,
        hide_window: stored.hide_window,
        auto_send: stored.auto_send,
        hotkey_state: ScreenshotHotkeyState::Unsupported,
    })
}

/// 改两项开关；带了快捷键就拒绝，库里的快捷键不动。调用方（命令层）已经核过账号作用域。
pub(crate) async fn settings_set(
    app: &AppHandle,
    state: &AppState,
    patch: ScreenshotSettingsPatch,
) -> CommandResult<ScreenshotSettings> {
    if patch.hotkey.is_some() {
        return Err(fail(SCREENSHOT_UNSUPPORTED, HOTKEY_UNSUPPORTED));
    }
    let user_root = state.user_root();
    let current = settings::load(&user_root)?;
    let next = settings::Stored {
        hide_window: patch.hide_window.unwrap_or(current.hide_window),
        auto_send: patch.auto_send.unwrap_or(current.auto_send),
        ..current
    };
    settings::save(&user_root, &next)?;
    settings_get(app, state).await
}

/// 没有快捷键可暂停，照常返回。
pub(crate) async fn hotkey_suspend(_app: &AppHandle, _suspended: bool) -> CommandResult<()> {
    Ok(())
}

/// 开始截图，结果送回 `origin_label`。
pub(crate) async fn start(
    app: &AppHandle,
    origin_label: &str,
) -> CommandResult<ScreenshotStartResult> {
    session::start(app, origin_label)
}

/// 目标窗口取结果 PNG。
pub(crate) fn result_take(caller_label: &str, session_id: &str) -> CommandResult<Vec<u8>> {
    session::take_result(caller_label, session_id)
}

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

/// 没有快捷键要随账号注册 / 注销。
pub(crate) async fn on_account_scope_ready(_app: &AppHandle, _state: &AppState) {}

pub(crate) async fn on_signed_out(_app: &AppHandle) {}
