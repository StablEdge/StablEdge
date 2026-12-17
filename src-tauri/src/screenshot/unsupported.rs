//! 非 Windows 平台：命令一律返回 `SCREENSHOT_UNSUPPORTED`，账号钩子什么都不做。
//! 签名与 `win` 模块一一对应，命令层不用分平台。

use tauri::{AppHandle, Webview};

use crate::commands::error::CommandResult;
use crate::screenshot::codes::unsupported;
use crate::screenshot::types::{
    ScreenshotOverlayBootstrap, ScreenshotSettings, ScreenshotSettingsPatch, ScreenshotStartResult,
};
use crate::state::AppState;

pub(crate) async fn settings_get(
    _app: &AppHandle,
    _state: &AppState,
) -> CommandResult<ScreenshotSettings> {
    Err(unsupported())
}

pub(crate) async fn settings_set(
    _app: &AppHandle,
    _state: &AppState,
    _patch: ScreenshotSettingsPatch,
) -> CommandResult<ScreenshotSettings> {
    Err(unsupported())
}

pub(crate) async fn hotkey_suspend(_app: &AppHandle, _suspended: bool) -> CommandResult<()> {
    Err(unsupported())
}

pub(crate) async fn start(
    _app: &AppHandle,
    _origin_label: &str,
) -> CommandResult<ScreenshotStartResult> {
    Err(unsupported())
}

pub(crate) fn result_take(_caller_label: &str, _session_id: &str) -> CommandResult<Vec<u8>> {
    Err(unsupported())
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

pub(crate) async fn on_account_scope_ready(_app: &AppHandle, _state: &AppState) {}

pub(crate) async fn on_signed_out(_app: &AppHandle) {}
