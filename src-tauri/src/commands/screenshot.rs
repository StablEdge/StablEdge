//! 输入框截图命令（0.4.6，`screenshot_*`）：只取参、鉴权，逻辑在 [`crate::screenshot`]。
//!
//! 前五条只给应用界面窗口调（guard 的 `SURFACE_ONLY_COMMANDS`）；`screenshot_overlay_*` 只给
//! 框选窗口调，宿主按调用方 label 认会话与屏号，前端不传会话 id。

use tauri::{AppHandle, State, Webview};

use crate::commands::error::CommandResult;
use crate::commands::scope_guard::account_write_guard;
use crate::screenshot::{
    self, ScreenshotBytes, ScreenshotOverlayBootstrap, ScreenshotRawBody, ScreenshotSettings,
    ScreenshotSettingsPatch, ScreenshotStartResult,
};
use crate::state::{AccountScopeToken, AppState};

/// 三项截图设置与快捷键当前的注册状态。
#[tauri::command]
#[specta::specta]
pub async fn screenshot_settings_get(
    app: AppHandle,
    state: State<'_, AppState>,
) -> CommandResult<ScreenshotSettings> {
    screenshot::settings_get(&app, &state).await
}

/// 改设置（没给的项不变）。改快捷键时注册成功且落库成功才算改成，返回改后的设置。
#[tauri::command]
#[specta::specta]
pub async fn screenshot_settings_set(
    app: AppHandle,
    state: State<'_, AppState>,
    patch: ScreenshotSettingsPatch,
    scope_token: AccountScopeToken,
) -> CommandResult<ScreenshotSettings> {
    const OP: &str = "screenshot_settings_set";
    let _scope_guard = account_write_guard(&state, &scope_token, OP).await?;
    screenshot::settings_set(&app, &state, patch).await
}

/// 录制改键期间暂停快捷键（免得按下去就开始截图）；忘了恢复时宿主 30 秒后自己恢复。
#[tauri::command]
#[specta::specta]
pub async fn screenshot_hotkey_suspend(app: AppHandle, suspended: bool) -> CommandResult<()> {
    screenshot::hotkey_suspend(&app, suspended).await
}

/// 开始截图，结果送回发起窗口。已有会话时返回它的 id。
#[tauri::command]
#[specta::specta]
pub async fn screenshot_start(
    app: AppHandle,
    webview: Webview,
) -> CommandResult<ScreenshotStartResult> {
    screenshot::start(&app, webview.label()).await
}

/// 取结果 PNG（原始字节）：只有目标窗口能取，取一次即删。
#[tauri::command]
#[specta::specta]
pub async fn screenshot_result_take(
    webview: Webview,
    session_id: String,
) -> CommandResult<ScreenshotBytes> {
    screenshot::result_take(webview.label(), &session_id).map(ScreenshotBytes)
}

/// 框选窗口挂载：取本屏几何与会话信息，交来 `overlay_active` 的事件通道（`Channel` 的 id 串）。
#[tauri::command]
#[specta::specta]
pub async fn screenshot_overlay_bootstrap(
    app: AppHandle,
    webview: Webview,
    channel: String,
) -> CommandResult<ScreenshotOverlayBootstrap> {
    screenshot::overlay_bootstrap(&app, &webview, &channel)
}

/// 本屏冻结帧：RGBA 原始字节，长度 = 物理宽 × 高 × 4。
#[tauri::command]
#[specta::specta]
pub async fn screenshot_overlay_frame(
    app: AppHandle,
    webview: Webview,
) -> CommandResult<ScreenshotBytes> {
    screenshot::overlay_frame(&app, webview.label()).map(ScreenshotBytes)
}

/// 本屏已画好首帧；各屏都报了以后一起显示。
#[tauri::command]
#[specta::specta]
pub async fn screenshot_overlay_ready(app: AppHandle, webview: Webview) -> CommandResult<()> {
    screenshot::overlay_ready(&app, webview.label())
}

/// 本屏开始拉框：宿主经各框选窗口的通道发 `overlay_active`，别的屏清掉选区。
#[tauri::command]
#[specta::specta]
pub async fn screenshot_overlay_claim(app: AppHandle, webview: Webview) -> CommandResult<()> {
    screenshot::overlay_claim(&app, webview.label())
}

/// 提交选区 PNG。请求体是原始字节（不经 JSON），生成的签名里没有这个参数。
#[tauri::command]
#[specta::specta]
pub async fn screenshot_overlay_commit(
    app: AppHandle,
    webview: Webview,
    png: ScreenshotRawBody,
) -> CommandResult<()> {
    screenshot::overlay_commit(&app, webview.label(), png.0)
}

/// 取消本次截图（Esc / 取消按钮）。
#[tauri::command]
#[specta::specta]
pub async fn screenshot_overlay_cancel(app: AppHandle, webview: Webview) -> CommandResult<()> {
    screenshot::overlay_cancel(&app, webview.label())
}
